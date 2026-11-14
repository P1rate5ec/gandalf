import { classifyPlainReply } from "../domain/confirmation/index.js";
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
import { pendingActionOf } from "../services/pending_actions.js";
import {
	awaitedAction,
	handleAwaitedReply,
	noteLapsed,
	noteNeverHeard,
	repeatPendingReadBack,
} from "./confirmation_flow.js";
import { detectCrossTurnCard } from "./cross_turn_card.js";
import { handleFallbackInput, hangUp } from "./fallback_flow.js";
import {
	decisiveDigit,
	handleKeypadOnAwaited,
	keypadToModel,
	MAX_DTMF_DIGITS,
} from "./keypad_flow.js";
import { EVENTS, LINES } from "./lines.js";
import {
	callbackIfCaptured,
	closeForLimit,
	limitReached,
	modelTurn,
} from "./model_turn.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { CallerInput, OutputEvent } from "./types.js";

export { modelTurn } from "./model_turn.js";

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
	if (core.mode === "normal") {
		await noteLapsed(core, turn);
		await noteNeverHeard(core, turn);
	}
	const screen = screenForEmergency(text, core.deps.lexicon);
	const isFirstEmergency = screen.is_emergency && !core.emergencyDelivered;
	if (core.mode !== "normal") {
		if (isFirstEmergency) yield* emergency(core, turn, screen.matched);
		// The fallback machine only ever sees the redacted text (R-15).
		yield* handleFallbackInput(core, turn, { kind: "speech", text });
		return;
	}
	if (isFirstEmergency) {
		core.history.addCaller(text);
		yield* emergency(core, turn, screen.matched);
		yield* core.speakCode(turn, [LINES.emergency_follow_up]);
		core.history.addEvent(EVENTS.emergency_delivered);
		return;
	}
	// Task 10: a reply to the awaited, heard read-back is decided by code, not the model.
	const heard = await awaitedAction(core, turn);
	if (heard !== undefined) {
		yield* handleAwaitedReply(core, turn, heard, text, input.confidence);
		return;
	}
	core.history.addCaller(text);
	// R2-W2-C6: no reply check ran, so the model is told that nothing was saved.
	if (
		classifyPlainReply(text) === "agreed" ||
		(await pendingActionOf(core.services, core.callId)) !== undefined
	)
		core.history.addEvent(EVENTS.nothing_saved);
	yield* modelTurn(core, turn);
	yield* repeatPendingReadBack(core, turn);
}

/**
 * R-05 keypad path. The card path and the fallback machine come first; then, in normal mode,
 * a key decides only the awaited, heard read-back (task 12, `handleKeypadOnAwaited`). Any
 * other key reaches the model as a keypad event (1 or 2, or anything with an action pending:
 * nothing was saved). Task 13: after `noteLapsed`, `noteNeverHeard` closes an action whose
 * code prompts were never reported heard. Every
 * model-path turn ends with the pending read-back repeated by code (task 11).
 */
async function* keypad(
	core: SessionCore,
	turn: TurnState,
	input: Extract<CallerInput, { kind: "dtmf" }>,
): AsyncGenerator<OutputEvent> {
	core.silenceCount = 0;
	const recorded = await recordCallerInput(core, input);
	if (core.mode === "normal") {
		await noteLapsed(core, turn);
		await noteNeverHeard(core, turn);
	}
	const digits = recorded.text;
	if (recorded.card_removed) {
		// H-2: a payment-card number typed on the keypad never reaches the model, the
		// fallback machine (it is never a callback number), a tool or a read-back decision.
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
	// Ruling I: the decisive digit is read from the entry as received, not the stored text.
	if (!(yield* handleKeypadOnAwaited(core, turn, digits, input.digits)))
		yield* keypadToModel(core, turn, digits, input.digits);
	yield* repeatPendingReadBack(core, turn);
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

/**
 * Ruling H: after the keypad prompt spoken at the model-call cap, only a decisive keypad 1 or
 * 2 (ruling I's `decisiveDigit`, on the entry as received), or a
 * plain spoken yes or no to that prompt heard to the end of its content (the standard reply
 * gate, for the action `action_id` the prompt was for), goes on to its normal path. A plain
 * reply has no digits, so card redaction cannot change its class.
 */
async function answersCapPrompt(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
	action_id: string,
): Promise<boolean> {
	if (input.kind === "dtmf") return decisiveDigit(input.digits) !== undefined;
	if (input.kind !== "speech") return false;
	const plain = classifyPlainReply(input.text);
	if (plain !== "agreed" && plain !== "declined") return false;
	return (await awaitedAction(core, turn))?.id === action_id;
}

/**
 * Round-3 note 2: any other input after the cap's keypad prompt closes the call politely,
 * so the prompt is spoken at most once. The caller's words are kept first (redacted), and a
 * first emergency still gets its script before the close (R-15).
 */
async function* closeAfterCapPrompt(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	const spoke = input.kind === "speech" && input.text.trim() !== "";
	if (!spoke && input.kind !== "dtmf") {
		yield* closeForLimit(core, turn, "model_calls");
		return;
	}
	const { text } = await recordCallerInput(core, input);
	if (spoke && !core.emergencyDelivered) {
		const screen = screenForEmergency(text, core.deps.lexicon);
		if (screen.is_emergency) yield* emergency(core, turn, screen.matched);
	}
	yield* closeForLimit(core, turn, "model_calls");
}

export async function* handleCallerInput(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	// Round-3 note 2: read and cleared before any other handling.
	const capPromptFor = core.capKeypadPromptFor;
	core.capKeypadPromptFor = undefined;
	if (limitReached(core)) {
		yield* closeForLimit(core, turn);
		return;
	}
	core.callerInputs++;
	if (
		capPromptFor !== undefined &&
		!(await answersCapPrompt(core, turn, input, capPromptFor))
	) {
		yield* closeAfterCapPrompt(core, turn, input);
		return;
	}
	if (input.kind === "speech") {
		if (input.text.trim() === "") yield* silence(core, turn);
		else yield* speech(core, turn, input);
	} else if (input.kind === "dtmf") yield* keypad(core, turn, input);
	else yield* silence(core, turn);
}
