import { classifyPlainReply } from "../domain/confirmation/index.js";
import { pendingActionOf } from "../services/pending_actions.js";
import {
	afterScreen,
	carriesWords,
	firstEmergency,
	type NotedInput,
	noteCallerInput,
	persistCallerInput,
	recordEmergency,
	scriptInHistory,
	speakEmergency,
} from "./caller_input.js";
import {
	awaitedAction,
	handleAwaitedReply,
	handleBackchannel,
	noteBackchannel,
	noteLapsed,
	noteNeverHeard,
	repeatPendingReadBack,
} from "./confirmation_flow.js";
import { isDatabaseUnavailable } from "./dependency_error.js";
import { handleFallbackInput, hangUp } from "./fallback_flow.js";
import {
	decisiveDigit,
	handleKeypadOnAwaited,
	keypadToModel,
} from "./keypad_flow.js";
import { EVENTS, LINES } from "./lines.js";
import {
	callbackIfCaptured,
	closeForLimit,
	limitReached,
	modelTurn,
	sayIfNothingSaid,
} from "./model_turn.js";
import {
	handOffOtherLanguage,
	takeOtherLanguageNumber,
} from "./other_language.js";
import { ownerRequestsTurn } from "./owner_requests.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { CallerInput, OutputEvent } from "./types.js";

export { modelTurn } from "./model_turn.js";

/**
 * Task 13b Part K: the caller's words are noted in memory and screened before the turn touches
 * the database; a first emergency is spoken at once, whatever the database then does. With
 * the database up the stores, audits (card_redacted, then the urgent task and
 * emergency_triggered) and the model's history keep their order.
 */
async function* speech(
	core: SessionCore,
	turn: TurnState,
	input: Extract<CallerInput, { kind: "speech" }>,
): AsyncGenerator<OutputEvent> {
	core.silenceCount = 0;
	const noted = noteCallerInput(core, input);
	const { text } = noted;
	const matched = firstEmergency(core, input, noted);
	if (matched !== undefined) yield* speakEmergency(core, turn);
	noteBackchannel(core, turn, text);
	await afterScreen(core, matched, async () => {
		await persistCallerInput(core, input, noted);
		if (core.mode === "normal") {
			await noteLapsed(core, turn);
			await noteNeverHeard(core, turn);
		}
	});
	if (core.mode !== "normal") {
		if (matched !== undefined) await recordEmergency(core, matched);
		// The fallback machine only ever sees the redacted text (R-15).
		yield* handleFallbackInput(core, turn, { kind: "speech", text });
		return;
	}
	if (matched !== undefined) {
		core.history.addCaller(text);
		scriptInHistory(core, turn);
		await recordEmergency(core, matched);
		yield* core.speakCode(turn, [emergencyFollowUp(core)]);
		core.history.addEvent(EVENTS.emergency_delivered);
		return;
	}
	// D-165: the owner's word comes after the emergency screen and before anything else.
	if ((yield* ownerRequestsTurn(core, turn)) === "ended") return;
	if (core.ownerHolds) {
		// A person from the team answers this chat: the words are kept, the model says nothing.
		core.history.addCaller(text);
		return;
	}
	if (yield* handleBackchannel(core, turn, text)) return;
	// L-16: words that are certainly another language go to a person, never to the model.
	if (yield* handOffOtherLanguage(core, turn, text)) return;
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
 * Task 13b Part L: after the card path decides (a card entry is never screened) and before any
 * database access or read-back handling, a keyed emergency number takes the first-emergency path.
 */
async function* keypad(
	core: SessionCore,
	turn: TurnState,
	input: Extract<CallerInput, { kind: "dtmf" }>,
): AsyncGenerator<OutputEvent> {
	core.silenceCount = 0;
	const recorded = noteCallerInput(core, input);
	const matched = firstEmergency(core, input, recorded);
	if (matched !== undefined) yield* speakEmergency(core, turn);
	await afterScreen(core, matched, async () => {
		await persistCallerInput(core, input, recorded);
		if (core.mode === "normal") {
			await noteLapsed(core, turn);
			await noteNeverHeard(core, turn);
		}
	});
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
	if (matched !== undefined) {
		yield* keyedEmergency(core, turn, recorded, matched);
		return;
	}
	if (core.mode !== "normal") {
		yield* handleFallbackInput(core, turn, { kind: "dtmf", digits });
		return;
	}
	if (yield* takeOtherLanguageNumber(core, turn, digits)) return;
	// Ruling I: the decisive digit is read from the entry as received, not the stored text.
	if (!(yield* handleKeypadOnAwaited(core, turn, digits, input.digits)))
		yield* keypadToModel(core, turn, digits, input.digits);
	yield* repeatPendingReadBack(core, turn);
}

/**
 * Part L, after the script: in normal mode the speech path's follow-up, then the pending
 * read-back repeated (nothing was committed or declined); otherwise the fallback machine's
 * current question again (an emergency number is never a callback number).
 */
async function* keyedEmergency(
	core: SessionCore,
	turn: TurnState,
	recorded: NotedInput,
	matched: string[],
): AsyncGenerator<OutputEvent> {
	if (core.mode !== "normal") {
		await recordEmergency(core, matched);
		const again = core.fallback.currentQuestion();
		yield* core.speakCode(turn, again.lines);
		turn.actions.push(...again.actions);
		return;
	}
	core.history.addEvent(EVENTS.keypad(recorded.text, ""));
	scriptInHistory(core, turn);
	await recordEmergency(core, matched);
	yield* core.speakCode(turn, [emergencyFollowUp(core)]);
	core.history.addEvent(EVENTS.emergency_delivered);
	yield* repeatPendingReadBack(core, turn);
}

function emergencyFollowUp(core: SessionCore): string {
	return core.isText
		? LINES.emergency_follow_up_text
		: LINES.emergency_follow_up;
}

async function* silence(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent> {
	if (core.mode !== "normal") {
		yield* handleFallbackInput(core, turn, { kind: "silence" });
		return;
	}
	// D-165: a quiet line is a moment to pass on the owner's word; it answers the silence.
	const said = turn.texts.length;
	if ((yield* ownerRequestsTurn(core, turn)) === "ended") return;
	if (core.ownerHolds || turn.texts.length > said) return;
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
	// Parts K and L: screened before the input is stored.
	const noted = noteCallerInput(core, input);
	const matched = firstEmergency(core, input, noted);
	if (matched !== undefined) yield* speakEmergency(core, turn);
	await afterScreen(core, matched, () =>
		persistCallerInput(core, input, noted),
	);
	if (matched !== undefined) {
		scriptInHistory(core, turn);
		await recordEmergency(core, matched);
	}
	yield* closeForLimit(core, turn, "model_calls");
}

/**
 * Task 13b Part M: a per-call limit reached at the start of an input. The input is screened and
 * stored first (a first emergency's script, then the urgent mark), then the call closes as
 * before. If storing meets an outage, the closing line is spoken and the outage taken to spool
 * mode as before this task (the record keeps the words and is urgent on a hit).
 */
async function* closeAtLimit(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	if (carriesWords(input)) {
		const noted = noteCallerInput(core, input);
		const matched = firstEmergency(core, input, noted);
		if (matched !== undefined) yield* speakEmergency(core, turn);
		try {
			await afterScreen(core, matched, () =>
				persistCallerInput(core, input, noted),
			);
		} catch (error) {
			if (!isDatabaseUnavailable(error)) throw error;
			yield* core.speakCode(turn, [LINES.limit_close]);
			throw error;
		}
		if (matched !== undefined) {
			scriptInHistory(core, turn);
			await recordEmergency(core, matched);
		}
	}
	yield* closeForLimit(core, turn);
}

/** One caller input in a turn; SA-4: a turn code handled ends with something said. */
export async function* handleCallerInput(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	yield* routeInput(core, turn, input);
	yield* sayIfNothingSaid(core, turn);
}

async function* routeInput(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	// Round-3 note 2: read and cleared before any other handling.
	const capPromptFor = core.capKeypadPromptFor;
	core.capKeypadPromptFor = undefined;
	if (limitReached(core)) {
		yield* closeAtLimit(core, turn, input);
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
