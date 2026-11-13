import {
	redactCardNumbers,
	SentenceSplitter,
	screenForEmergency,
} from "../domain/safety/index.js";
import {
	appendTurn,
	markCallUrgent,
	rewriteCallerTurn,
} from "../services/calls.js";
import { PRIORITY_HIGH, upsertTaskForCall } from "../services/intake.js";
import { latestProposed } from "../services/pending_actions.js";
import type { ToolResult } from "../tools/registry.js";
import { detectCrossTurnCard } from "./cross_turn_card.js";
import { runModelTurn } from "./dialogue_loop.js";
import {
	enterLlmFallback,
	handleFallbackInput,
	hangUp,
	SPOOL_REASON,
} from "./fallback_flow.js";
import { writeSpoolOnce } from "./finalize.js";
import { EVENTS, LINES } from "./lines.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { CallerInput, OutputEvent } from "./types.js";

const MAX_DTMF_DIGITS = 32;
const SUBSTANTIVE_WORDS = 3;

function sentencesOf(text: string): string[] {
	const splitter = new SentenceSplitter();
	return [...splitter.push(text), ...splitter.flush()];
}

/** True when a redacted text had a card number (or code) removed. */
function hadCard(redactions: number): boolean {
	return redactions > 0;
}

/**
 * R-15 extended: a card number split across this and the previous caller turn is
 * removed from both; the earlier turn is rewritten in storage, the transcript and the
 * model history. Returns the current text to store and the redactions found.
 */
async function redactAcrossTurns(
	core: SessionCore,
	current: string,
): Promise<{ text: string; redactions: number }> {
	const previous = core.lastCallerTurn;
	if (previous === undefined) return { text: current, redactions: 0 };
	const found = detectCrossTurnCard(previous.text, current);
	if (found.redactions === 0) return { text: current, redactions: 0 };
	if (core.mode !== "spool" && previous.row_id !== undefined)
		await rewriteCallerTurn(
			core.services,
			core.callId,
			previous.row_id,
			found.previous,
		);
	const entry = core.transcript[previous.transcript_index];
	if (entry !== undefined) entry.text = found.previous;
	if (previous.in_history) core.history.rewriteLastCaller(found.previous);
	return { text: found.current, redactions: found.redactions };
}

/**
 * Stores the caller's input (redacted) and updates what the tool context reports.
 * Speech and keypad digits both pass card redaction before storage, before the
 * transcript and before any system-event line for the model is built (H-2).
 */
async function recordCallerInput(
	core: SessionCore,
	input: CallerInput,
): Promise<{ text: string; card_removed: boolean }> {
	if (input.kind === "silence") return { text: "", card_removed: false };
	const raw =
		input.kind === "speech"
			? input.text.replace(/\s+/g, " ").trim()
			: input.digits.replace(/[^0-9*#]/g, "").slice(0, MAX_DTMF_DIGITS);
	const redaction = redactCardNumbers(raw);
	let text = redaction.text.replace(/\s+/g, " ").trim();
	let redactions = redaction.redactions;
	if (input.kind === "speech") {
		const across = await redactAcrossTurns(core, text);
		text = across.text;
		redactions += across.redactions;
	}
	const transcript_index = core.transcript.length;
	core.transcript.push({ role: "caller", text });
	core.lastInputKind = input.kind;
	core.lastConfidence = input.kind === "speech" ? input.confidence : undefined;
	if (input.kind === "speech") {
		core.ledger.addFromCallerText(text);
		if (text.split(" ").filter((w) => w !== "").length >= SUBSTANTIVE_WORDS)
			core.substantiveSpeech = true;
	}
	let row_id: string | undefined;
	if (core.mode !== "spool") {
		const row = await appendTurn(core.services, core.callId, {
			role: "caller",
			kind: input.kind,
			text,
			...(input.kind === "speech" && input.confidence !== undefined
				? { stt_confidence: input.confidence }
				: {}),
		});
		core.latestCallerSeq = row.seq;
		row_id = row.id;
	}
	core.lastCallerTurn =
		input.kind === "speech"
			? {
					text,
					transcript_index,
					in_history: core.mode === "normal",
					...(row_id !== undefined ? { row_id } : {}),
				}
			: undefined;
	// R-15: one audit event per caller turn, count only. The text stored above is
	// already redacted, so the storage layer finds nothing and writes no second event.
	if (hadCard(redactions))
		await core.audit("card_redacted", { count: redactions });
	return { text, card_removed: hadCard(redactions) };
}

export function limitReached(core: SessionCore): boolean {
	const { limits } = core.services.config;
	return (
		core.callerInputs >= limits.max_turns ||
		core.elapsedCallMs() >= limits.max_call_minutes * 60_000
	);
}

async function callbackIfCaptured(
	core: SessionCore,
	why: string,
	always = false,
): Promise<void> {
	if ((!always && !core.substantiveSpeech) || core.mode === "spool") return;
	await upsertTaskForCall(core.services, core.callId, {
		kind: "callback",
		title: `Callback: call closed (${why})`,
		body: "The call was closed before the caller's need was fully handled.",
		actor: "system",
	});
}

/** R-17: a turn, duration, model-call or tool-call cap closes the call politely. */
export async function* closeForLimit(
	core: SessionCore,
	turn: TurnState,
	limit:
		| "turns_or_duration"
		| "model_calls"
		| "tool_calls" = "turns_or_duration",
): AsyncGenerator<OutputEvent> {
	yield* core.speakCode(turn, [LINES.limit_close]);
	await core.audit("limit_reached", {
		limit,
		caller_inputs: core.callerInputs,
		elapsed_ms: core.elapsedCallMs(),
		model_calls: core.modelCalls,
		tool_calls: core.toolCalls,
	});
	if (core.mode === "spool") await writeSpoolOnce(core, SPOOL_REASON);
	else
		await callbackIfCaptured(
			core,
			"limit reached",
			limit !== "turns_or_duration",
		);
	core.endReasonOverride = "limit_reached";
	hangUp(core, turn);
}

/** A model turn; a model failure switches the call to fallback mode (R-13). */
export async function* modelTurn(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent> {
	const outcome = yield* runModelTurn(core, turn);
	if (outcome.kind === "llm_failed")
		yield* enterLlmFallback(core, turn, outcome);
	else if (outcome.kind === "limit_reached")
		yield* closeForLimit(core, turn, outcome.limit);
}

/** R-15: the first emergency hit in a call is handled without the model. */
async function* emergency(
	core: SessionCore,
	turn: TurnState,
	matched: string[],
): AsyncGenerator<OutputEvent> {
	const { config } = core.services;
	core.emergencyDelivered = true;
	core.isUrgent = true;
	yield* core.speakCode(turn, sentencesOf(config.emergency.script_text));
	if (core.mode !== "spool") {
		if (config.emergency.notify_task) {
			await upsertTaskForCall(core.services, core.callId, {
				kind: "urgent",
				title: "Urgent situation reported",
				body: `Emergency language detected: ${matched.join(", ")}.`,
				priority: PRIORITY_HIGH,
				actor: "system",
			});
		}
		await markCallUrgent(core.services, core.callId);
		await core.audit("emergency_triggered", { matched_phrases: matched });
	}
}

async function* speech(
	core: SessionCore,
	turn: TurnState,
	input: Extract<CallerInput, { kind: "speech" }>,
): AsyncGenerator<OutputEvent> {
	core.silenceCount = 0;
	const { text } = await recordCallerInput(core, input);
	const screen = screenForEmergency(text, core.deps.lexicon);
	const isFirstEmergency = screen.is_emergency && !core.emergencyDelivered;
	if (core.mode !== "normal") {
		if (isFirstEmergency) yield* emergency(core, turn, screen.matched);
		// The fallback machine only ever sees the redacted text (R-15).
		yield* handleFallbackInput(core, turn, { kind: "speech", text });
		return;
	}
	core.history.addCaller(text);
	if (isFirstEmergency) {
		yield* emergency(core, turn, screen.matched);
		yield* core.speakCode(turn, [LINES.emergency_follow_up]);
		core.history.addEvent(EVENTS.emergency_delivered);
		return;
	}
	yield* modelTurn(core, turn);
}

function keypadOutcome(result: ToolResult, tool_name: string): string {
	if (result.status === "refused" && result.code === "dtmf_declined")
		return "the caller wants to change the details";
	const json = JSON.stringify({
		status: result.status,
		...(result.code !== undefined ? { code: result.code } : {}),
		...(result.data !== undefined ? { data: result.data } : {}),
		// The keypad path speaks nothing itself (task 12 changes that): the model is given
		// the outcome line to tell the caller, as before, under a name that is not `speak`.
		...(result.speak !== undefined
			? { outcome_to_tell_caller: result.speak }
			: {}),
	});
	return result.status === "ok"
		? `${tool_name} confirmed and done: ${json}`
		: `${tool_name} not confirmed: ${json}`;
}

/** R-05 keypad path: a pending read-back is decided by the digit, not by the model. */
async function* keypad(
	core: SessionCore,
	turn: TurnState,
	input: Extract<CallerInput, { kind: "dtmf" }>,
): AsyncGenerator<OutputEvent> {
	core.silenceCount = 0;
	const recorded = await recordCallerInput(core, input);
	const digits = recorded.text;
	if (recorded.card_removed) {
		// H-2: a payment-card number typed on the keypad never reaches the model, the
		// fallback machine (it is never a callback number) or a tool.
		if (core.mode === "normal") {
			yield* core.speakCode(turn, [LINES.no_payment_details]);
			core.history.addEvent(EVENTS.keypad_card_removed);
			return;
		}
		const again = core.fallback.currentQuestion();
		yield* core.speakCode(turn, [LINES.no_payment_details, ...again.lines]);
		turn.actions.push(...again.actions);
		return;
	}
	if (core.mode !== "normal") {
		yield* handleFallbackInput(core, turn, { kind: "dtmf", digits });
		return;
	}
	const decisive = digits.replace(/#+$/, "");
	const pending = await latestProposed(core.services, core.callId);
	let outcome = "";
	if (pending !== undefined && decisive !== "") {
		const result = await core.deps.registry.confirmByDtmf(
			core.toolContext(),
			decisive,
		);
		core.ledger.addFromToolResult(result);
		outcome = keypadOutcome(result, pending.tool_name);
	}
	core.history.addEvent(
		EVENTS.keypad(digits === "" ? "nothing" : digits, outcome),
	);
	yield* modelTurn(core, turn);
}

async function* silence(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent> {
	if (core.mode !== "normal") {
		yield* handleFallbackInput(core, turn, { kind: "silence" });
		return;
	}
	core.silenceCount++;
	const allowed = core.services.config.limits.silence_reprompts;
	if (core.silenceCount <= allowed) {
		const lines = LINES.silence_reprompts;
		const line = lines[Math.min(core.silenceCount - 1, lines.length - 1)];
		core.history.addEvent(EVENTS.silence);
		if (line !== undefined) yield* core.speakCode(turn, [line]);
		return;
	}
	yield* core.speakCode(turn, [LINES.silence_close]);
	await callbackIfCaptured(core, "caller silent");
	hangUp(core, turn);
}

export async function* handleCallerInput(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	if (limitReached(core)) {
		yield* closeForLimit(core, turn);
		return;
	}
	core.callerInputs++;
	if (input.kind === "speech") {
		if (input.text.trim() === "") yield* silence(core, turn);
		else yield* speech(core, turn, input);
	} else if (input.kind === "dtmf") yield* keypad(core, turn, input);
	else yield* silence(core, turn);
}
