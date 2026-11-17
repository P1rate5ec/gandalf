import { and, eq } from "drizzle-orm";
import { callTurns } from "../db/schema.js";
import {
	isCardRedactionOf,
	maskDigitRuns,
	redactCardNumbers,
} from "../domain/safety/index.js";
import { MAX_TURN_TEXT } from "./calls.js";
import { isUuid, type ServiceDeps } from "./deps.js";

/**
 * Task 13c (D-024): a stored turn of the call replaced by a more redacted form of itself (digit
 * runs masked, nothing else changed: `isCardRedactionOf`). False, with nothing changed, when the
 * turn is not the call's or `text` is not such a redaction of what is stored. Used by replay (a
 * card split across the outage boundary) and by the session (a withdrawn read-back).
 */
export async function redactStoredTurn(
	deps: ServiceDeps,
	call_id: string,
	turn_id: string,
	text: string,
): Promise<boolean> {
	if (!isUuid(turn_id)) return false;
	const [row] = await deps.db
		.select({ text: callTurns.text })
		.from(callTurns)
		.where(and(eq(callTurns.id, turn_id), eq(callTurns.callId, call_id)));
	if (row === undefined) return false;
	const redacted = redactCardNumbers(text.slice(0, MAX_TURN_TEXT)).text;
	if (redacted === row.text) return false;
	// Round 2 (OR-7): the stored text with every digit run masked is always a redaction of it,
	// however many runs it holds (the exact check stops at a fixed number of marks).
	const everyRunMasked = maskDigitRuns(row.text);
	if (
		!(everyRunMasked.masked > 0 && redacted === everyRunMasked.text) &&
		!isCardRedactionOf(redacted, row.text)
	)
		return false;
	await deps.db
		.update(callTurns)
		.set({ text: redacted })
		.where(and(eq(callTurns.id, turn_id), eq(callTurns.callId, call_id)));
	return true;
}

/** The stored turn with every digit run masked (a read-back of digits that were a card). */
export async function maskStoredTurnDigits(
	deps: ServiceDeps,
	call_id: string,
	turn_id: string,
): Promise<boolean> {
	if (!isUuid(turn_id)) return false;
	const [row] = await deps.db
		.select({ text: callTurns.text })
		.from(callTurns)
		.where(and(eq(callTurns.id, turn_id), eq(callTurns.callId, call_id)));
	if (row === undefined) return false;
	const masked = maskDigitRuns(row.text);
	if (masked.masked === 0) return false;
	return redactStoredTurn(deps, call_id, turn_id, masked.text);
}
