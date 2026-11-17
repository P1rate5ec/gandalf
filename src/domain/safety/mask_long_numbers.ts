import { normalizeSpokenText } from "./normalize_text.js";

/** A number at least this long may be a card's or a phone's digits (a phone number has 7 or more). */
export const MIN_SEQUENCE_DIGITS = 7;
export const NUMBER_REMOVED_MARK = "[number removed]";

const DIGIT_WORDS = [
	"zero",
	"oh",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
];
/** Said joiners (OP-34) and the standalone word "and" (HR-5). */
const JOINER_WORDS = ["dash", "hyphen", "dot", "space", "and"];
/** "double four" is two digits, "triple one" three. */
const REPEATERS: readonly [string, number][] = [
	["double", 2],
	["triple", 3],
];
/**
 * HR-5: written joiners. Any whitespace, a dot, a comma, a slash, a backslash, a semicolon, a
 * colon, a dash (every exotic dash is "-" in normal form), a parenthesis, a plus, an underscore
 * or a pipe.
 */
const JOINER_CHARS = new Set([...".,/\\;:-()+_|"]);
/** Directly before the first group, these are part of the number ("(416) ...", "+1 ..."). */
const LEADING_CHARS = new Set(["(", "+"]);

/** `\w` of a regular expression without the u flag: ASCII letters, digits and underscore. */
function isWordChar(char: string | undefined): boolean {
	if (char === undefined) return false;
	const c = char.charCodeAt(0);
	return (
		(c >= 48 && c <= 57) ||
		(c >= 65 && c <= 90) ||
		(c >= 97 && c <= 122) ||
		c === 95
	);
}

function isDigit(char: string | undefined): boolean {
	return char !== undefined && char >= "0" && char <= "9";
}

function isSpace(char: string | undefined): boolean {
	return char !== undefined && /\s/.test(char);
}

/**
 * `word` (lower-case ASCII letters) at `i` in any case. Setting bit 5 lowers an ASCII capital
 * and leaves a lower-case letter; no other character becomes a lower-case letter that way.
 */
function startsWithLetters(text: string, i: number, word: string): boolean {
	for (let k = 0; k < word.length; k++)
		if ((text.charCodeAt(i + k) | 32) !== word.charCodeAt(k)) return false;
	return true;
}

/**
 * The end of the whole word from `words` at `i` (word boundaries on both sides, any case), or -1.
 * Each word is at most six letters, so this is constant work per position.
 */
function wordAt(text: string, i: number, words: readonly string[]): number {
	if (isWordChar(text[i - 1])) return -1;
	for (const word of words)
		if (startsWithLetters(text, i, word) && !isWordChar(text[i + word.length]))
			return i + word.length;
	return -1;
}

/** A digit or a digit word at `i`: its end, or -1. */
function digitTokenAt(text: string, i: number): number {
	if (isDigit(text[i])) return i + 1;
	return wordAt(text, i, DIGIT_WORDS);
}

/** A spoken digit at `i` ("4", "four", "double four"): its end and digit count, or undefined. */
function spokenDigitAt(
	text: string,
	i: number,
): { end: number; digits: number } | undefined {
	if (!isWordChar(text[i - 1]))
		for (const [word, digits] of REPEATERS) {
			if (!startsWithLetters(text, i, word)) continue;
			let j = i + word.length;
			if (!isSpace(text[j])) continue;
			while (isSpace(text[j])) j++;
			const end = digitTokenAt(text, j);
			if (end >= 0) return { end, digits };
		}
	const end = digitTokenAt(text, i);
	return end >= 0 ? { end, digits: 1 } : undefined;
}

/** The end of one joiner at `i` (a joiner character or a said joiner word), or -1. */
function joinerAt(text: string, i: number): number {
	const char = text[i];
	if (char === undefined) return -1;
	if (JOINER_CHARS.has(char) || isSpace(char)) return i + 1;
	return wordAt(text, i, JOINER_WORDS);
}

/**
 * Round 5 (OP-31) and HR-5 (the coordinator's ruling, 2026-11-17): free text shown in a task keeps
 * its ordinary numbers and loses only those that could be a card's or a phone's. A digit SEQUENCE
 * is digits and digit words ("double"/"triple" counting 2 and 3) joined by any run of spaces,
 * punctuation (comma, slash, backslash, semicolon, colon, dot, any dash, parentheses, plus,
 * underscore, pipe) and the said joiners "dash", "hyphen", "dot", "space" and "and"; any other
 * word ends it. A sequence of MIN_SEQUENCE_DIGITS or more digits is replaced by
 * NUMBER_REMOVED_MARK, together with a run of "(" or "+" directly before its first group;
 * punctuation after its last group stays outside. Shorter sequences stay as written.
 *
 * A single left-to-right scan with no regular expression over the text: every position is read a
 * bounded number of times (once while extending a sequence, once more when the scan resumes after
 * the sequence's last digit), so the time is linear in the text even on hostile input. Pure; the
 * text is returned in normal form (normalizeSpokenText).
 */
export function maskLongNumbers(input: string): string {
	const text = normalizeSpokenText(input);
	let out = "";
	let copied = 0;
	let i = 0;
	while (i < text.length) {
		const first = spokenDigitAt(text, i);
		if (first === undefined) {
			i++;
			continue;
		}
		let digits = first.digits;
		let end = first.end;
		for (;;) {
			// Joiners (possibly none) after the last digit, then the next digit, if any.
			let j = end;
			for (let next = joinerAt(text, j); next >= 0; next = joinerAt(text, j))
				j = next;
			const more = spokenDigitAt(text, j);
			if (more === undefined) break;
			digits += more.digits;
			end = more.end;
		}
		if (digits >= MIN_SEQUENCE_DIGITS) {
			let start = i;
			while (start > copied && LEADING_CHARS.has(text[start - 1] ?? ""))
				start--;
			out += text.slice(copied, start) + NUMBER_REMOVED_MARK;
			copied = end;
		}
		i = end;
	}
	return out + text.slice(copied);
}
