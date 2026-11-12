import {
	redactCardNumbers,
	SentenceSplitter,
	screenForEmergency,
} from "../domain/safety/index.js";
import { appendTurn, markCallUrgent } from "../services/calls.js";
import { PRIORITY_HIGH, upsertTaskForCall } from "../services/intake.js";
import { latestProposed } from "../services/pending_actions.js";
import type { ToolResult } from "../tools/registry.js";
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

/** Stores the caller's input (redacted) and updates what the tool context reports. */
async function recordCallerInput(
	core: SessionCore,
	input: CallerInput,
): Promise<string> {
	if (input.kind === "silence") return "";
	const redaction =
		input.kind === "speech" ? redactCardNumbers(input.text) : undefined;
	const text =
		input.kind === "speech"
			? (redaction?.text ?? "").replace(/\s+/g, " ").trim()
			: input.digits.replace(/[^0-9*#]/g, "").slice(0, MAX_DTMF_DIGITS);
	core.transcript.push({ role: "caller", text });
	core.lastInputKind = input.kind;
	core.lastConfidence = input.kind === "speech" ? input.confidence : undefined;
	if (input.kind === "speech") {
		core.ledger.addFromCallerText(text);
		if (text.split(" ").filter((w) => w !== "").length >= SUBSTANTIVE_WORDS)
			core.substantiveSpeech = true;
	}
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
	}
	// R-15: one audit event per caller turn, count only. The text stored above is
	// already redacted, so the storage layer finds nothing and writes no second event.
	if (redaction !== undefined && redaction.redactions > 0)
		await core.audit("card_redacted", { count: redaction.redactions });
	return text;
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
): Promise<void> {
	if (!core.substantiveSpeech || core.mode === "spool") return;
	await upsertTaskForCall(core.services, core.callId, {
		kind: "callback",
		title: `Callback: call closed (${why})`,
		body: "The call was closed before the caller's need was fully handled.",
		actor: "system",
	});
}

/** R-17: a turn or duration cap closes the call politely. */
export async function* closeForLimit(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent> {
	yield* core.speakCode(turn, [LINES.limit_close]);
	await core.audit("limit_reached", {
		caller_inputs: core.callerInputs,
		elapsed_ms: core.elapsedCallMs(),
	});
	if (core.mode === "spool") await writeSpoolOnce(core, SPOOL_REASON);
	else await callbackIfCaptured(core, "limit reached");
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
	const text = await recordCallerInput(core, input);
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
		...(result.say !== undefined ? { say: result.say } : {}),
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
	const digits = await recordCallerInput(core, input);
	if (core.mode !== "normal") {
		yield* handleFallbackInput(core, turn, input);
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
