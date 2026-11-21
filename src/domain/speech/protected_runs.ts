import { isInvisible } from "./scan_support.js";
import type { Note } from "./types.js";

/**
 * The first pass over the text: runs of 13 or more digits. Such a run may be a payment-card
 * number, and this layer must never make one easier to say, so it is found before any
 * renderer runs and is copied exactly as written, with a note.
 *
 * A run is digits (of any script) with at most one separator between neighbours: a space, a
 * tab, a full stop, a comma, a slash or a dash, with any invisible characters around it.
 * Detecting card numbers properly (check digits, digit words, wider gaps) is the job of
 * `../safety/redact_card_numbers.ts`, upstream of speech; this pass only refuses to help.
 */

export const LONG_DIGIT_RUN = 13;
/** No more than this many characters between two digits of one run. */
const MAX_GAP = 4;

const DECIMAL_DIGIT = /^\p{Nd}$/u;
const SEPARATORS = " \t.,/- ‐‑‒–—―";

export interface DigitRun {
	readonly start: number;
	readonly end: number;
}

/** How many UTF-16 units the digit at `index` takes: 0 when it is not a digit. */
function digitLength(text: string, index: number): 0 | 1 | 2 {
	const code = text.charCodeAt(index);
	if (code >= 48 && code <= 57) return 1;
	// The first decimal digit outside ASCII is U+0660.
	if (!(code >= 0x660)) return 0;
	const point = text.codePointAt(index) ?? 0;
	if (!DECIMAL_DIGIT.test(String.fromCodePoint(point))) return 0;
	return point > 0xffff ? 2 : 1;
}

/** The index of the next digit when only a permitted gap lies between; otherwise -1. */
function afterGap(text: string, from: number): number {
	let index = from;
	let separators = 0;
	while (index < text.length && index - from < MAX_GAP) {
		if (digitLength(text, index) > 0) return index;
		const char = text[index] ?? "";
		if (SEPARATORS.includes(char)) {
			if (++separators > 1) return -1;
		} else if (!isInvisible(char)) return -1;
		index++;
	}
	return index < text.length && digitLength(text, index) > 0 ? index : -1;
}

export function findLongDigitRuns(text: string): {
	runs: DigitRun[];
	nonAscii: Note | undefined;
	operations: number;
} {
	const runs: DigitRun[] = [];
	let nonAsciiCount = 0;
	let nonAsciiStart = -1;
	let nonAsciiEnd = -1;
	let operations = 0;
	let index = 0;
	while (index < text.length) {
		operations++;
		let length = digitLength(text, index);
		if (length === 0) {
			index++;
			continue;
		}
		const start = index;
		let count = 0;
		let end = index;
		for (;;) {
			operations++;
			if (text.charCodeAt(index) > 57) {
				if (nonAsciiCount++ === 0) nonAsciiStart = index;
				nonAsciiEnd = index + length;
			}
			count++;
			index += length;
			end = index;
			length = digitLength(text, index);
			if (length > 0) continue;
			const next = afterGap(text, index);
			if (next < 0) break;
			operations += next - index;
			index = next;
			length = digitLength(text, index);
		}
		if (count >= LONG_DIGIT_RUN) runs.push({ start, end });
		index = end;
	}
	return {
		runs,
		operations,
		nonAscii:
			nonAsciiCount === 0
				? undefined
				: {
						kind: "non_ascii_digits",
						sourceStart: nonAsciiStart,
						sourceEnd: nonAsciiEnd,
						detail: `${nonAsciiCount} digit characters outside ASCII are left as written, never read as numbers`,
					},
	};
}
