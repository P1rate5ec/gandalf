/**
 * One normal form for every safety check (R-11b, R-15). Applied inside
 * extractMoneyAndPercentClaims, guardSpokenClaims, redactCardNumbers and
 * screenForEmergency, so look-alike characters cannot slip a figure or a card number
 * past a check that only knows ASCII.
 *
 * Steps, in order:
 *  1. strip zero-width, soft-hyphen and bidi control characters;
 *  2. NFKC (full-width and small-form "$", "%", digits and letters become ASCII);
 *  3. every remaining Unicode decimal digit (\p{Nd}: Arabic-Indic, Devanagari, ...)
 *     becomes its ASCII digit;
 *  4. exotic spaces become " ", exotic dashes and minus signs become "-".
 * Curly quotes and apostrophes are left as they are (the checks handle them), so plain
 * text passes through unchanged. Pure and deterministic.
 */

const INVISIBLE = /[­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
const EXOTIC_SPACE = /[   -   　]/g;
const EXOTIC_DASH = /[‐-―−⸺⸻﹘﹣－]/g;
const NON_ASCII_DIGIT = /(?![0-9])\p{Nd}/gu;
const DIGIT = /\p{Nd}/u;

/** Unicode decimal digits come in contiguous runs of ten (0..9); find the run's zero. */
function asciiDigit(char: string): string {
	const code = char.codePointAt(0);
	if (code === undefined) return char;
	let start = code;
	while (start > 0 && DIGIT.test(String.fromCodePoint(start - 1))) start--;
	return String((code - start) % 10);
}

export function normalizeSpokenText(text: string): string {
	return text
		.replace(INVISIBLE, "")
		.normalize("NFKC")
		.replace(NON_ASCII_DIGIT, asciiDigit)
		.replace(EXOTIC_SPACE, " ")
		.replace(EXOTIC_DASH, "-");
}

/** An invisible character between two letters, which step 1 would glue together. */
const INVISIBLE_IN_WORDS = new RegExp(
	String.raw`(?<=\p{L})(?:${INVISIBLE.source})+(?=\p{L})`,
	"gu",
);

/**
 * The card checks' normal form (RD-2 finding 7): as `normalizeSpokenText`, but an invisible
 * character between two letters is a space, so digit words it joined ("one\u200Bone") are read
 * as words. Card checks only: elsewhere a soft hyphen inside a word keeps the word whole.
 */
export function normalizeCardText(text: string): string {
	return normalizeSpokenText(text.replace(INVISIBLE_IN_WORDS, " "));
}
