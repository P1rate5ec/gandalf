/**
 * F-7 ruling R11 (a), D-145. A bare number the CALLER says (no currency word) is the
 * caller's price figure only when the wording right around it makes it one:
 * - right after it: "each" (not "each of"), "apiece", "a piece", "a board", "a unit",
 *   "per <word>" (not "per cent"), or "then";
 * - right before it: "how about", "would you take", "can you do", "I'll pay", "I'd pay",
 *   or "offer" / "offer is", and then only when the number ends the clause or a money cue
 *   follows ("each", "for the posts").
 * Never: a quantity ("I need 100 boards", "I'll take 25 then"), a date or time ("on the
 * 25th", "3 pm", "at 3"), a phone number, an address, an identifier, a dimension, or a
 * trigger that is not right before the number ("Can you do Tuesday at 3?"). A number
 * already read as money or a percentage (with a currency or percent word) is left to that
 * reading. Fail closed: when unsure, the figure does not count, so the haggle goes to the
 * owner. A bare number is major units: 25 -> 2500, "17.50" / "seventeen fifty" -> 1750.
 * Deterministic wording filter only; it reads `text` already in normal form.
 */
import {
	type Candidate,
	digitCandidates,
	isNotMoney,
	overlaps,
	phoneLikeSpans,
	type Span,
	spelledCandidates,
} from "./bare_numbers.js";

/** After the number: the caller is naming a price per unit, or settling on it ("then"). */
export const CALLER_FIGURE_CUES_AFTER =
	/^\s*(?:each(?![\s-]+of\b)|apiece|a\s+(?:piece|board|unit)|per\s+(?!cent\b)[a-z]+|then)\b/i;

/** Before the number, with only spaces between: a haggling phrase. */
export const CALLER_FIGURE_CUES_BEFORE =
	/\b(?:how\s+about|would\s+you\s+take|can\s+you\s+do|i'll\s+pay|i'd\s+pay|offer(?:\s+is)?)\s+$/i;

/**
 * Right before the number (and no haggling phrase), these make it a count ("I'll take 25
 * then", "I need 10 each of ..."), never a price.
 */
const QUANTITY_BEFORE =
	/\b(?:take|took|taking|need|needs|want|wants|order|ordering|buy|buying|get|getting|send|bring|deliver|have|has|got)\s+(?:like\s+|about\s+|maybe\s+)?$/i;

/** After a prefix trigger, the number must end the clause or be followed by a money cue. */
const CLAUSE_END_OR_MONEY_CUE =
	/^\s*(?:[.!?]|$|each(?![\s-]+of\b)|apiece|a\s+(?:piece|board|unit)\b|per\s+(?!cent\b)[a-z]+|then\b|for\s+(?:the|a|an|this|that|it|them|both|all|those|these|each|your)\b)/i;

function withPlainApostrophes(text: string): string {
	return text.replace(/[‘’ʼ]/g, "'");
}

function isCallerFigure(text: string, item: Candidate): boolean {
	const before = withPlainApostrophes(text.slice(0, item.start));
	const after = text.slice(item.end);
	const haggle = CALLER_FIGURE_CUES_BEFORE.test(before);
	if (!haggle && QUANTITY_BEFORE.test(before)) return false;
	if (/^[\s-]+each[\s-]+of\b/i.test(after)) return false;
	if (isNotMoney(text, item)) return false;
	if (CALLER_FIGURE_CUES_AFTER.test(after)) return true;
	return haggle && CLAUSE_END_OR_MONEY_CUE.test(after);
}

/**
 * Cent amounts of the bare figures the caller states as a price in `text` (normal form).
 * `covered` are spans already read as money or percentages.
 */
export function findCallerBareFigures(
	text: string,
	covered: readonly Span[],
): number[] {
	const candidates = [
		...digitCandidates(text),
		...spelledCandidates(text),
	].filter((item) => !overlaps(item, covered));
	if (candidates.length === 0) return [];
	const phones = phoneLikeSpans(text, candidates);
	const found: number[] = [];
	for (const item of candidates) {
		if (overlaps(item, phones)) continue;
		// The first reading is the major-unit one (dollars, or a dollars-and-cents pair).
		const cents = item.cents_readings[0];
		if (cents === undefined || !Number.isSafeInteger(cents) || cents <= 0)
			continue;
		if (isCallerFigure(text, item)) found.push(cents);
	}
	return found;
}
