import { CARD_MARK } from "./card_windows.js";
import { type DigitNormalForm, digitNormalForm } from "./digit_normal_form.js";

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
 *
 * D-137's step (digitNormalForm) is NOT here but in cardNormalForm below, which every card check
 * uses: here it would remove ESC from what maskContactData returns, and the untrusted-text cleaner
 * could then no longer drop an ANSI sequence whole, so "555<ESC>[m123<ESC>[m4567" would be shown
 * as "555[m123[m4567", unmasked (tests/unit/untrusted_text/mask_contact_data_round2.test.ts, F2).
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

/**
 * An invisible character between two letters, which D-137's step and step 1 would glue: step 1's
 * list and, for D-137, every default-ignorable code point (U+034F, U+206A-U+206F, variation
 * selectors), every Cf (tag characters among them) and the Hangul fillers. A visible mark (an
 * accent, Mn or Me that is not default-ignorable) is not a gap: it is part of its letter.
 */
const INVISIBLE_IN_WORDS = new RegExp(
	String.raw`(?<=\p{L})(?:${INVISIBLE.source}|[\p{Default_Ignorable_Code_Point}\p{Cf}\u115F\u1160\u3164\uFFA0])+(?=\p{L})`,
	"gu",
);

/**
 * The card checks' normal form (RD-2 finding 7): as `normalizeSpokenText`, but an invisible
 * character between two letters is a space, so digit words it joined ("one\u200Bone") are read
 * as words. Card checks only: elsewhere a soft hyphen inside a word keeps the word whole.
 * D-137: then digitNormalForm (digit_normal_form.ts, byte-identical to the owner registry's) runs
 * before any digit is counted: NFC; every default-ignorable code point, Cf, Mn, Me, tag
 * character, Hangul filler, lone surrogate and non-whitespace control removed; every Nd digit
 * ASCII. Fail closed: a text with no such form is, whole, the card mark.
 */
export function normalizeCardText(text: string): string {
	const form = cardNormalForm(text);
	return form.ok ? form.text : CARD_MARK;
}

/** normalizeCardText's form, or not ok (D-137): the card paths then mask the whole text. */
export function cardNormalForm(text: unknown): DigitNormalForm {
	if (typeof text !== "string") return { ok: false };
	const form = digitNormalForm(text.replace(INVISIBLE_IN_WORDS, " "));
	return form.ok ? { ok: true, text: normalizeSpokenText(form.text) } : form;
}
