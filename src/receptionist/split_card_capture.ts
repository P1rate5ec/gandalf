import type { TrailPush } from "../domain/safety/card_stream.js";
import { maskDigitRuns } from "../domain/safety/index.js";
import type { SessionCore } from "./session_core.js";

/** Fewer digits are never taken as a phone number (fallback_mode.ts, other_language.ts). */
const MIN_PHONE_DIGITS = 7;

/** What a split card withdrew: stored rows to mask, and a saved number to take off the contact. */
export interface SplitCardWithdrawal {
	/** Stored assistant rows whose digit runs are masked in storage too. */
	rows: string[];
	/** The digits of a callback number taken from the card's first half (none when none was). */
	phone_digits: string[];
	/**
	 * F4 (H1R-4): true only when a number the fallback had taken as the phone (the bounded close)
	 * was withdrawn; a candidate that was only read back is not a captured number.
	 */
	captured_phone: boolean;
}

const digitsOf = (value: string | undefined): string[] =>
	value === undefined ? [] : [value.replace(/\D/g, "")];

/**
 * Task 13c (R13B-5) and round 2 (OR-1, OR-2): a card number split across two caller turns. Every
 * assistant line spoken since the earlier caller turn has its digit runs masked, in every mode:
 * in the transcript (so a spool record never holds them), in the model's history (so the next
 * request, and a retry of it, never sends them) and, through the returned rows, in storage. The
 * fallback machine's read-back candidate is withdrawn (never kept as the phone); a number it had
 * already taken is returned so storage drops it too. Memory only.
 */
export function withdrawSplitCardCapture(
	core: SessionCore,
	previous_transcript_index: number,
	previous_in_history: boolean,
): SplitCardWithdrawal {
	const before = core.fallback.captured();
	const capturedBefore = core.fallback.hasCapturedPhone();
	core.fallback.withdrawReadBack();
	const after = core.fallback.captured();
	const captured_phone = capturedBefore && !core.fallback.hasCapturedPhone();
	const phone_digits = [
		...(after.phone_raw === undefined ? digitsOf(before.phone_raw) : []),
		...(after.phone_e164 === undefined ? digitsOf(before.phone_e164) : []),
	];
	const mask = (text: string) => maskDigitRuns(text).text;
	if (previous_in_history) core.history.maskAssistantSinceLastCaller(mask);
	return {
		rows: maskReadBacks(core, previous_transcript_index),
		phone_digits,
		captured_phone,
	};
}

/** Masks the digit runs of every assistant line after `index`; returns the stored rows of them. */
function maskReadBacks(core: SessionCore, after: number): string[] {
	const rows: string[] = [];
	core.transcript.forEach((entry, index) => {
		if (index <= after || entry.role !== "assistant") return;
		const masked = maskDigitRuns(entry.text);
		if (masked.masked === 0) return;
		entry.text = masked.text;
		if (entry.turn_id === undefined) return;
		core.maskedTurns.add(entry.turn_id);
		const row = core.turnRows.get(entry.turn_id);
		if (row !== undefined) rows.push(row);
	});
	return rows;
}

/**
 * A card completed across earlier inputs (D-082), keypad entries included. Their texts are
 * rewritten in the transcript and the history, and the receptionist's lines since the first of
 * them are masked, as above. A number the code had taken from a whole part of the card (the
 * fallback's candidate, the other-language keypad entry) is withdrawn; any other number stays.
 */
export function withdrawBurnedInputs(
	core: SessionCore,
	burned: TrailPush["burned"],
	card_parts: TrailPush["card_parts"],
): SplitCardWithdrawal {
	const none = { rows: [], phone_digits: [], captured_phone: false };
	if (burned.length === 0) return none;
	for (const { seq, text } of burned) {
		const entry = core.transcript[seq];
		if (entry === undefined || entry.role !== "caller") continue;
		core.history.rewriteCallerText(entry.text, text);
		core.history.rewriteKeypadDigits(entry.text, text);
		entry.text = text;
	}
	core.history.maskAssistantDigits((value) => maskDigitRuns(value).text);
	const rows = maskReadBacks(core, Math.min(...burned.map((b) => b.seq)));
	const parts = card_parts.filter((part) => part.length >= MIN_PHONE_DIGITS);
	if (parts.length === 0) return { ...none, rows };
	const capturedBefore = core.fallback.hasCapturedPhone();
	const { phone_raw, phone_e164 } = core.fallback.captured();
	const held = [...digitsOf(phone_raw), ...digitsOf(phone_e164)];
	if (held.some((h) => parts.some((part) => h.endsWith(part))))
		core.fallback.withdrawReadBack();
	return {
		rows,
		phone_digits: parts,
		captured_phone: capturedBefore && !core.fallback.hasCapturedPhone(),
	};
}
