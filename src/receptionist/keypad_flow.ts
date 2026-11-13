import { closeAction } from "../services/action_close.js";
import { awaitedAction, commitEvent } from "./confirmation_flow.js";
import { EVENTS } from "./lines.js";
import { modelTurn } from "./model_turn.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { OutputEvent } from "./types.js";

/** The keypad length limit: an entry longer than this is never decisive (and is cut for storage). */
export const MAX_DTMF_DIGITS = 32;

/** ASCII whitespace (tab, line feed, form feed, carriage return, space) at either end. */
const EDGE_ASCII_SPACE = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g;

/**
 * Ruling I: the one rule for a decisive keypad digit, fail closed. `raw` is the entry as
 * received, before any cutting or cleaning. It is a decisive `1` or `2` only when it is no
 * longer than the keypad length limit and, trimmed of ASCII whitespace at both ends, is
 * exactly that digit followed by zero or more `#`. Anything else is "other digits".
 */
export function decisiveDigit(raw: string): "1" | "2" | undefined {
	if (raw.length > MAX_DTMF_DIGITS) return undefined;
	const match = /^([12])#*$/.exec(raw.replace(EDGE_ASCII_SPACE, ""));
	return match?.[1] === "1" ? "1" : match?.[1] === "2" ? "2" : undefined;
}

/** The keypad event for the model: the digits as the existing keypad event gives them. */
function keypadEvent(digits: string): string {
	return EVENTS.keypad(digits === "" ? "nothing" : digits, "");
}

/**
 * Task 12 (K-05): a keypad press on the awaited, heard read-back. The gate is the reply
 * flow's own (`awaitedAction`: the action awaited when the turn began and still the call's
 * latest heard one). Returns false, doing nothing, when no action passes it; the caller of
 * this function then gives the model the keypad event (and, for 1 or 2, that nothing was
 * saved). Otherwise, on the entry as received (`raw`, ruling I's `decisiveDigit`):
 * - `1` commits only through `registry.confirmAndCommit` (source dtmf); code speaks the
 *   outcome, and the model is told it by the task-10 event chosen by the result;
 * - `2` closes the action declined by dtmf, and the model is told the caller declined;
 * - anything else changes nothing, and the turn goes on as a keypad event.
 * Then the model answers. `digits` is the stored (cleaned, redacted) entry, used only for the
 * keypad event line. No digit is written to an audit here.
 */
export async function* handleKeypadOnAwaited(
	core: SessionCore,
	turn: TurnState,
	digits: string,
	raw: string,
): AsyncGenerator<OutputEvent, boolean> {
	const heard = await awaitedAction(core, turn);
	if (heard === undefined) return false;
	const decisive = decisiveDigit(raw);
	const tool = heard.toolName;
	if (decisive === "1") {
		const result = await core.deps.registry.confirmAndCommit(
			core.toolContext(),
			{ action_id: heard.id, source: "dtmf", dtmf_digits: "1" },
		);
		core.ledger.addFromToolResult(result);
		if (result.speak !== undefined) yield* core.speakCode(turn, [result.speak]);
		core.history.addEvent(commitEvent(tool, result));
	} else if (decisive === "2") {
		const closed = await closeAction(core.services, {
			call_id: core.callId,
			action_id: heard.id,
			status: "declined",
			by: "dtmf",
		});
		core.history.addEvent(
			closed ? EVENTS.declined_by_caller(tool) : EVENTS.confirmation_closed,
		);
	} else {
		core.history.addEvent(keypadEvent(digits));
	}
	yield* modelTurn(core, turn);
	return true;
}

/**
 * The keypad path when no read-back is awaited and heard: the keypad event, and for a
 * decisive 1 or 2 the nothing-saved event (nothing was committed or declined), then the
 * model answers.
 */
export async function* keypadToModel(
	core: SessionCore,
	turn: TurnState,
	digits: string,
	raw: string,
): AsyncGenerator<OutputEvent> {
	core.history.addEvent(keypadEvent(digits));
	if (decisiveDigit(raw) !== undefined)
		core.history.addEvent(EVENTS.nothing_saved);
	yield* modelTurn(core, turn);
}
