import { normalizeSpokenText } from "./normalize_text.js";
import { CARD_REDACTION_MARK } from "./redact_card_numbers.js";

/*
 * Task 13c (D-024): two pure checks for a transcript turn whose digits were masked after it was
 * first written (a card number split across two turns, a read-back of withdrawn digits).
 *
 * - `maskDigitRuns` replaces every run of digits (and digit words) holding at least
 *   MIN_MASKED_DIGITS digits with CARD_REDACTION_MARK.
 * - `isCardRedactionOf(redacted, original)` is true when `redacted` is `original` with one or
 *   more runs of digits, digit words and separators replaced by CARD_REDACTION_MARK, and nothing
 *   else changed. It lets a stored text be replaced by a more redacted one (it only ever removes
 *   digits), never by other words.
 */

const DIGIT_WORDS = "zero|oh|one|two|three|four|five|six|seven|eight|nine";
const SEPARATOR_WORDS =
	"double|triple|dash|hyphen|slash|dot|and|then|space|comma";
const DIGIT_TOKEN = String.raw`(?:\d|\b(?:${DIGIT_WORDS})\b)`;
const DIGIT_RUN = new RegExp(
	String.raw`${DIGIT_TOKEN}(?:(?:[\s.,/\-]|\b(?:${SEPARATOR_WORDS})\b)*${DIGIT_TOKEN})*`,
	"gi",
);
const DIGIT_COUNT = new RegExp(DIGIT_TOKEN, "gi");

/** Runs with fewer digits stay (a "press 1" in a fixed line is not a number). */
export const MIN_MASKED_DIGITS = 4;
/** Above these, the check refuses (fail closed: the texts are then treated as different). */
const MAX_MARKS = 8;
const MAX_TEXT = 8000;

/** Every run of at least MIN_MASKED_DIGITS digits replaced by the card redaction mark. */
export function maskDigitRuns(text: string): { text: string; masked: number } {
	let masked = 0;
	const out = normalizeSpokenText(text).replace(DIGIT_RUN, (run) => {
		if ((run.match(DIGIT_COUNT) ?? []).length < MIN_MASKED_DIGITS) return run;
		masked++;
		return CARD_REDACTION_MARK;
	});
	return { text: out, masked };
}

const DIGIT_OF_WORD: Readonly<Record<string, string>> = {
	zero: "0",
	oh: "0",
	one: "1",
	two: "2",
	three: "3",
	four: "4",
	five: "5",
	six: "6",
	seven: "7",
	eight: "8",
	nine: "9",
};

/**
 * Task 13c round 2 (OR-1): the digits (digit words read as digits) of every run `maskDigitRuns`
 * would mask, in order. A number saved from a run that turned out to be part of a card is found
 * by these digits (phone_withdrawal.ts); nothing here is stored or logged.
 */
export function digitRunsOf(text: string): string[] {
	const runs: string[] = [];
	for (const run of normalizeSpokenText(text).match(DIGIT_RUN) ?? []) {
		const digits = (run.match(DIGIT_COUNT) ?? [])
			.map((token) => DIGIT_OF_WORD[token.toLowerCase()] ?? token)
			.join("");
		if (digits.length >= MIN_MASKED_DIGITS) runs.push(digits);
	}
	return runs;
}

/** A number at least this long may be a card's or a phone's digits (a phone number has 7 or more). */
export const MIN_SEQUENCE_DIGITS = 7;
export const NUMBER_REMOVED_MARK = "[number removed]";
const SEQUENCE_JOINERS = "dash|hyphen|dot|space";
/** "double four" is two digits, "triple one" three. */
const SPOKEN_DIGIT = String.raw`(?:\b(?:double|triple)\s+)?${DIGIT_TOKEN}`;
const NUMBER_SEQUENCE = new RegExp(
	String.raw`${SPOKEN_DIGIT}(?:(?:[\s.\-]|\b(?:${SEQUENCE_JOINERS})\b)*${SPOKEN_DIGIT})*`,
	"gi",
);
const SPOKEN_DIGIT_ONE = new RegExp(SPOKEN_DIGIT, "gi");

/**
 * Round 5 (OP-31, the coordinator's refinement): free text shown in a task keeps its ordinary
 * numbers and loses only those that could be a card's or a phone's. A digit SEQUENCE is digits
 * and digit words joined only by spaces, dashes or dots (written or said: "dash", "dot"); a
 * comma, a slash or any other word ends it. A sequence of MIN_SEQUENCE_DIGITS or more digits is
 * replaced by NUMBER_REMOVED_MARK; shorter ones ("2 bathrooms", "1998", "unit 12, 45 King St")
 * stay. Pure; the text is returned in normal form (normalizeSpokenText).
 */
export function maskLongNumbers(text: string): string {
	return normalizeSpokenText(text).replace(NUMBER_SEQUENCE, (run) => {
		let digits = 0;
		for (const [token] of run.matchAll(SPOKEN_DIGIT_ONE)) {
			const word = token.toLowerCase();
			digits += word.startsWith("triple")
				? 3
				: word.startsWith("double")
					? 2
					: 1;
		}
		return digits >= MIN_SEQUENCE_DIGITS ? NUMBER_REMOVED_MARK : run;
	});
}

const WORD_CHAR = /[A-Za-z0-9_]/;
const DIGIT_WORD_SET = new Set(DIGIT_WORDS.split("|"));
const RUN_WORDS = [...DIGIT_WORDS.split("|"), ...SEPARATOR_WORDS.split("|")];
const SEPARATOR_CHAR = /[\s.,/-]/;

/** The run token (digit, separator character, digit or separator word) at `j`, if any. */
function tokenAt(
	text: string,
	j: number,
): { end: number; digit: boolean } | undefined {
	const char = text[j];
	if (char === undefined) return undefined;
	if (char >= "0" && char <= "9") return { end: j + 1, digit: true };
	if (SEPARATOR_CHAR.test(char)) return { end: j + 1, digit: false };
	if (j > 0 && WORD_CHAR.test(text[j - 1] ?? "")) return undefined;
	const lower = text.slice(j, j + 6).toLowerCase();
	for (const word of RUN_WORDS) {
		if (!lower.startsWith(word)) continue;
		const after = text[j + word.length];
		if (after !== undefined && WORD_CHAR.test(after)) continue;
		return { end: j + word.length, digit: DIGIT_WORD_SET.has(word) };
	}
	return undefined;
}

/**
 * `original` is parts[0] + run + parts[1] + run + ... + parts[k], each run made of run tokens
 * only and holding at least one digit. Linear in the text per part (no backtracking): from the
 * positions reachable after a part, every run token is walked once.
 */
function matchesWithRuns(original: string, parts: readonly string[]): boolean {
	const [first, ...rest] = parts;
	if (first === undefined || !original.startsWith(first)) return false;
	let reach = [first.length];
	for (const [index, part] of rest.entries()) {
		const last = index === rest.length - 1;
		const visited = new Set<number>();
		const next = new Set<number>();
		for (const start of [...reach].sort((a, b) => a - b)) {
			let j = start;
			let digit = false;
			for (;;) {
				if (visited.has(j)) break;
				visited.add(j);
				const token = tokenAt(original, j);
				if (token === undefined) break;
				j = token.end;
				digit ||= token.digit;
				if (!digit || !original.startsWith(part, j)) continue;
				if (last) {
					if (j + part.length === original.length) return true;
				} else next.add(j + part.length);
			}
		}
		if (last) return false;
		reach = [...next];
		if (reach.length === 0) return false;
	}
	return false;
}

/** True when `redacted` is `original` with digit runs (only) replaced by the redaction mark. */
export function isCardRedactionOf(redacted: string, original: string): boolean {
	if (redacted.length > MAX_TEXT || original.length > MAX_TEXT) return false;
	const parts = redacted.split(CARD_REDACTION_MARK);
	const marks = parts.length - 1;
	if (marks === 0 || marks > MAX_MARKS) return false;
	// Two marks with nothing between them could split one run any number of ways: refused.
	if (parts.slice(1, -1).some((part) => part === "")) return false;
	for (const candidate of new Set([original, normalizeSpokenText(original)]))
		if (candidate !== redacted && matchesWithRuns(candidate, parts))
			return true;
	return false;
}
