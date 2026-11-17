import { maskDigitRuns } from "../domain/safety/index.js";
import type { SessionCore } from "./session_core.js";

/**
 * Task 13c (R13B-5): a card number split across two fallback answers. The earlier answer's digits
 * were taken as the callback number and read back; now that they turned out to be part of a
 * card, the fallback machine's candidate is withdrawn (never kept as the phone) and every
 * assistant line spoken since that answer has its digit runs masked in the transcript (so the
 * spool record never holds them). Returns the stored rows of those lines, to be masked in the
 * database too (by persistCallerInput, when the database is in use). Memory only. Normal mode
 * has no fallback capture and is left alone.
 */
export function withdrawSplitCardCapture(
	core: SessionCore,
	previous_transcript_index: number,
): string[] {
	if (core.mode === "normal") return [];
	core.fallback.withdrawReadBack();
	const rows: string[] = [];
	core.transcript.forEach((entry, index) => {
		if (index <= previous_transcript_index || entry.role !== "assistant")
			return;
		const masked = maskDigitRuns(entry.text);
		if (masked.masked === 0) return;
		entry.text = masked.text;
		const row =
			entry.turn_id === undefined
				? undefined
				: core.turnRows.get(entry.turn_id);
		if (row !== undefined) rows.push(row);
	});
	return rows;
}
