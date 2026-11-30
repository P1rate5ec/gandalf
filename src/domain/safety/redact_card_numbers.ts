import {
	hasCardWords,
	NO_PHONE,
	type PhoneShape,
	phoneAt,
	phoneWindowAllowed,
} from "./complete_phone.js";
import { passesLuhn } from "./luhn.js";
import { normalizeSpokenText } from "./normalize_text.js";

export { passesLuhn } from "./luhn.js";

/**
 * Card-number redaction (R-15, T-08). The text is first put in normal form
 * (normalizeSpokenText: full-width and other Unicode digits become ASCII) and the
 * RETURNED text is that normalised text with redactions applied, so what is stored is
 * exactly what was checked. A transcriber writes a spoken card number as digits or
 * digit words ("four", "oh", "double four", "triple two") separated by spaces,
 * punctuation (- . , /) or separator words ("dash", "hyphen", "slash", "dot", "and",
 * "then", "space", "comma"). We find runs of such groups, Luhn-check each candidate
 * window of 13-19 digits that starts and ends on a group boundary, and replace it.
 * Phone numbers (10-11 digits) and non-Luhn runs are left alone. When a separator WORD
 * joins two groups, both must be at most 6 digits (so a phone number "and" an order
 * number are not glued into a false card). A number split across two caller turns is
 * handled by detectCrossTurnCard. Known gap: digits split by other words.
 *
 * D-109, fix round 1: a complete phone said with phone words ("call me at 416 555 0101") at the
 * start of a run is atomic (complete_phone.ts): a window may hold all of it, from its first digit
 * (or right after its 1 / +cc group), only when the window is of a card's shape; a window after it
 * is judged as before; one that starts inside it or takes part of it is never taken. So the phone
 * is not joined by chance to the digits after it, and a card said right after it is found whole.
 */

export const CARD_REDACTION_MARK = "[card number removed]";
export const SECURITY_CODE_REDACTION_MARK = "[security code removed]";

const MIN_CARD_DIGITS = 13;
const MAX_CARD_DIGITS = 19;
const DIGIT_WORD = "zero|oh|one|two|three|four|five|six|seven|eight|nine";
const GROUP_PATTERN = new RegExp(
	String.raw`\d+|\b(?:(double|triple)\s+)?(${DIGIT_WORD})\b`,
	"gi",
);
export const SEPARATOR_WORDS = "dash|hyphen|slash|dot|and|then|space|comma";
const GROUP_GAP = new RegExp(
	String.raw`^(?:[\s.,/-]|\b(?:${SEPARATOR_WORDS})\b)*$`,
	"i",
);
const WORD_IN_GAP = new RegExp(String.raw`\b(?:${SEPARATOR_WORDS})\b`, "i");
const MAX_GAP_CHARS = 24;
const MAX_GROUP_DIGITS_ACROSS_WORD = 6;

const DIGIT_WORDS: Readonly<Record<string, string>> = {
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

export type Group = { start: number; end: number; digits: string };
export type Span = { start: number; end: number };

function findGroups(text: string): Group[] {
	const groups: Group[] = [];
	for (const match of text.matchAll(GROUP_PATTERN)) {
		const raw = match[0];
		const [, repeat, word] = match;
		const digit = word ? (DIGIT_WORDS[word.toLowerCase()] ?? "") : "";
		const times =
			repeat?.toLowerCase() === "triple" ? 3 : repeat !== undefined ? 2 : 1;
		const digits = word ? digit.repeat(times) : raw;
		groups.push({
			start: match.index,
			end: match.index + raw.length,
			digits,
		});
	}
	return groups;
}

function isGroupGap(gap: string, left: Group, right: Group): boolean {
	if (gap.length > MAX_GAP_CHARS || !GROUP_GAP.test(gap)) return false;
	if (!WORD_IN_GAP.test(gap)) return true;
	return (
		left.digits.length <= MAX_GROUP_DIGITS_ACROSS_WORD &&
		right.digits.length <= MAX_GROUP_DIGITS_ACROSS_WORD
	);
}

/** The card spans of each run of `text`, a complete phone at a run's start kept atomic. */
function spansOf(text: string): { run: Group[]; spans: Span[] }[] {
	const cardWords = hasCardWords(text);
	return splitIntoRuns(text, findGroups(text)).map((run) => ({
		run,
		spans: findCardSpans(run, phoneAt(text, run, cardWords)),
	}));
}

function splitIntoRuns(text: string, groups: Group[]): Group[][] {
	const runs: Group[][] = [];
	let current: Group[] = [];
	for (const group of groups) {
		const previous = current[current.length - 1];
		if (
			previous &&
			!isGroupGap(text.slice(previous.end, group.start), previous, group)
		) {
			runs.push(current);
			current = [];
		}
		current.push(group);
	}
	if (current.length > 0) runs.push(current);
	return runs;
}

/**
 * The last group of the window that starts at group `from` and holds exactly `count` digits,
 * when that window passes the Luhn check; -1 when there is no such window.
 */
function windowEnd(
	run: readonly Group[],
	from: number,
	count: number,
	phone: PhoneShape,
): number {
	let digits = "";
	for (let to = from; to < run.length; to++) {
		digits += run[to]?.digits ?? "";
		if (digits.length > count) return -1;
		if (digits.length === count) {
			const allowed =
				phone.groups === 0
					? passesLuhn(digits)
					: phoneWindowAllowed(phone, from, to, digits);
			return allowed ? to : -1;
		}
	}
	return -1;
}

/**
 * Spans of Luhn-valid windows in one run, in text order. The rule is unchanged: the longest
 * window wins, then the earliest, and the same rule then holds on the groups left of it and right
 * of it. N1: found in one pass per card length, longest first, each pass from the left, taking a
 * window when none of its groups is already in a taken one. That picks the same windows as
 * scanning the run for its best window and then each side again, without scanning any group more
 * than once per length, so the work grows with the run's length and not with its square.
 * Exported for the proofs (tests/unit/card_redaction/). `phone`: a complete phone at the run's
 * start, whose windows complete_phone.ts allows (the same rule, among the windows it allows).
 */
export function findCardSpans(
	run: readonly Group[],
	phone: PhoneShape = NO_PHONE,
): Span[] {
	const taken = new Uint8Array(run.length); // 1: the group is inside a taken window
	const lastOf = new Int32Array(run.length).fill(-1); // by first group: the window's last group
	for (let count = MAX_CARD_DIGITS; count >= MIN_CARD_DIGITS; count--) {
		for (let from = 0; from < run.length; from++) {
			if (taken[from] === 1) continue;
			const to = windowEnd(run, from, count, phone);
			if (to < 0 || taken.subarray(from, to + 1).includes(1)) continue;
			taken.fill(1, from, to + 1);
			lastOf[from] = to;
		}
	}
	const spans: Span[] = [];
	for (let from = 0; from < run.length; from++) {
		const first = run[from];
		const last = run[lastOf[from] ?? -1];
		if (first && last) spans.push({ start: first.start, end: last.end });
	}
	return spans;
}

const CODE_LABEL = "(?:cvv2?|cvc2?|cid|security code|verification code)";
const CODE_AFTER_LABEL = new RegExp(
	String.raw`\b(${CODE_LABEL})\b((?:\s+(?:number|code))?(?:\s+is)?[\s:,#-]*)(\d{3,4})\b`,
	"gi",
);
const CODE_BEFORE_LABEL = new RegExp(
	String.raw`\b\d{3,4}\b(?=\s*(?:is\s+)?(?:the\s+|my\s+)?${CODE_LABEL}\b)`,
	"gi",
);

function redactSecurityCodes(text: string): { text: string; count: number } {
	let count = 0;
	const afterLabel = text.replace(
		CODE_AFTER_LABEL,
		(_match, label: string, middle: string) => {
			count++;
			return `${label}${middle}${SECURITY_CODE_REDACTION_MARK}`;
		},
	);
	const result = afterLabel.replace(CODE_BEFORE_LABEL, () => {
		count++;
		return SECURITY_CODE_REDACTION_MARK;
	});
	return { text: result, count };
}

/**
 * Replace Luhn-valid card numbers with a marker. A labelled 3-4 digit security code is
 * redacted only when the same text also contained a card number. `redactions` counts
 * card numbers plus security codes.
 */
export function redactCardNumbers(input: string): {
	text: string;
	redactions: number;
} {
	const text = normalizeSpokenText(input);
	const spans = spansOf(text).flatMap((found) => found.spans);
	if (spans.length === 0) return { text, redactions: 0 };
	spans.sort((a, b) => a.start - b.start);
	let output = "";
	let cursor = 0;
	for (const span of spans) {
		output += text.slice(cursor, span.start) + CARD_REDACTION_MARK;
		cursor = span.end;
	}
	output += text.slice(cursor);
	const codes = redactSecurityCodes(output);
	return { text: codes.text, redactions: spans.length + codes.count };
}

/** The digits of each Luhn-valid card number `redactCardNumbers` removes from `input`. */
export function cardNumbersIn(input: string): string[] {
	const text = normalizeSpokenText(input);
	return spansOf(text).flatMap(({ run, spans }) =>
		spans.map((span) =>
			run
				.filter((g) => g.start >= span.start && g.end <= span.end)
				.map((g) => g.digits)
				.join(""),
		),
	);
}

/** Text before the first group / after the last group that may only be separators. */
const EDGE_FILLER = new RegExp(
	String.raw`^(?:[\s.,/!?;:-]|\b(?:${SEPARATOR_WORDS}|um|uh|so|the rest is|rest is|it's|its|is)\b)*$`,
	"i",
);

/**
 * R-15 extended: a card number split across two consecutive caller turns. When the
 * trailing digit run of `previous` joined with the leading digit run of `current` holds
 * a Luhn-valid 13-19 digit window that uses groups from BOTH turns, both texts come back
 * normalised with their part replaced by CARD_REDACTION_MARK (redactions = 1).
 * Otherwise both inputs come back unchanged with redactions 0. Run redactCardNumbers on
 * each turn first; this only adds the cross-turn case.
 */
export function detectCrossTurnCard(
	previous: string,
	current: string,
): { previous: string; current: string; redactions: number } {
	const found = splitCardAcross(previous, current);
	return found === undefined
		? { previous, current, redactions: 0 }
		: { previous: found.previous, current: found.current, redactions: 1 };
}

/** `detectCrossTurnCard`'s split card with its digits; undefined when there is none. */
export function splitCardAcross(
	previous: string,
	current: string,
): { previous: string; current: string; digits: string } | undefined {
	const before = normalizeSpokenText(previous);
	const after = normalizeSpokenText(current);
	const tail = splitIntoRuns(before, findGroups(before)).at(-1);
	// A complete phone at the tail's start is atomic (D-109, fix round 1).
	const phone =
		tail === undefined
			? NO_PHONE
			: phoneAt(before, tail, hasCardWords(before) || hasCardWords(after));
	const head = splitIntoRuns(after, findGroups(after))[0];
	if (!tail || !head) return undefined;
	const tailEnd = tail[tail.length - 1];
	const headStart = head[0];
	if (!tailEnd || !headStart) return undefined;
	if (!EDGE_FILLER.test(before.slice(tailEnd.end))) return undefined;
	if (!EDGE_FILLER.test(after.slice(0, headStart.start))) return undefined;
	let best: { from: number; to: number; digits: string } | undefined;
	for (let from = 0; from < tail.length; from++) {
		const tailDigits = tail
			.slice(from)
			.map((group) => group.digits)
			.join("");
		let digits = tailDigits;
		for (let to = 0; to < head.length; to++) {
			digits += head[to]?.digits ?? "";
			if (digits.length > MAX_CARD_DIGITS) break;
			if (
				digits.length >= MIN_CARD_DIGITS &&
				(!best || digits.length > best.digits.length) &&
				(phone.groups === 0
					? passesLuhn(digits)
					: phoneWindowAllowed(phone, from, tail.length + to, digits))
			)
				best = { from, to, digits };
		}
	}
	if (!best) return undefined;
	const cutFrom = tail[best.from];
	const cutTo = head[best.to];
	if (!cutFrom || !cutTo) return undefined;
	return {
		previous: `${before.slice(0, cutFrom.start)}${CARD_REDACTION_MARK}${before.slice(tailEnd.end)}`,
		current: `${after.slice(0, headStart.start)}${CARD_REDACTION_MARK}${after.slice(cutTo.end)}`,
		digits: best.digits,
	};
}
