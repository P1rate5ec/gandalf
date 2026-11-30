// Sweep C, N1: the card redaction as it was BEFORE the fix (src/domain/safety/redact_card_numbers.ts
// in the tree at fba2d3c), kept here only as the reference the equivalence proofs compare against
// (n1_redaction_equivalence.test.ts). Copied unchanged apart from the two renamed functions
// (`referenceFindCardSpans`, `referenceRedactCardNumbers`), the dropped `export` of the rest and
// the formatter's line breaks.
// Its recursive `referenceFindCardSpans` is the step that took time with the square of a run's
// length. Never import this from `src/`; never "fix" it: it must stay the old behaviour.
import { normalizeSpokenText } from "../../../src/domain/safety/normalize_text.js";

const CARD_REDACTION_MARK = "[card number removed]";
const SECURITY_CODE_REDACTION_MARK = "[security code removed]";

const MIN_CARD_DIGITS = 13;
const MAX_CARD_DIGITS = 19;
const DIGIT_WORD = "zero|oh|one|two|three|four|five|six|seven|eight|nine";
const GROUP_PATTERN = new RegExp(
	String.raw`\d+|\b(?:(double|triple)\s+)?(${DIGIT_WORD})\b`,
	"gi",
);
const SEPARATOR_WORDS = "dash|hyphen|slash|dot|and|then|space|comma";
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

function passesLuhn(digits: string): boolean {
	let sum = 0;
	let shouldDouble = false;
	for (let index = digits.length - 1; index >= 0; index--) {
		let digit = digits.charCodeAt(index) - 48;
		if (shouldDouble) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		shouldDouble = !shouldDouble;
	}
	return digits.length > 0 && sum % 10 === 0;
}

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

/** Spans of Luhn-valid windows in one run: longest first, then earliest; recurse on both sides. */
export function referenceFindCardSpans(run: Group[]): Span[] {
	let best: { from: number; to: number; digitCount: number } | undefined;
	for (let from = 0; from < run.length; from++) {
		let digits = "";
		for (let to = from; to < run.length; to++) {
			digits += run[to]?.digits ?? "";
			if (digits.length > MAX_CARD_DIGITS) break;
			if (
				digits.length >= MIN_CARD_DIGITS &&
				passesLuhn(digits) &&
				(!best || digits.length > best.digitCount)
			) {
				best = { from, to, digitCount: digits.length };
			}
		}
	}
	if (!best) return [];
	const first = run[best.from];
	const last = run[best.to];
	if (!first || !last) return [];
	return [
		...referenceFindCardSpans(run.slice(0, best.from)),
		{ start: first.start, end: last.end },
		...referenceFindCardSpans(run.slice(best.to + 1)),
	];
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
export function referenceRedactCardNumbers(input: string): {
	text: string;
	redactions: number;
} {
	const text = normalizeSpokenText(input);
	const spans = splitIntoRuns(text, findGroups(text)).flatMap(
		referenceFindCardSpans,
	);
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

/**
 * D-109: the old implementation's runs and card spans of `input`, on its normal form (the text
 * the spans index). Only reads the functions above; it changes nothing they do.
 */
export function referenceRunsAndSpans(input: string): {
	text: string;
	runs: Group[][];
	spans: Span[];
} {
	const text = normalizeSpokenText(input);
	const runs = splitIntoRuns(text, findGroups(text));
	const spans = runs
		.flatMap(referenceFindCardSpans)
		.sort((a, b) => a.start - b.start);
	return { text, runs, spans };
}

/**
 * D-109: the old redaction with each run first cut by `split` (the test's own reading of ruling R4:
 * a complete phone said with phone words is a run of its own). With a `split` that returns the run
 * whole, this is exactly referenceRedactCardNumbers.
 */
export function referenceRedactWithSplit(
	input: string,
	split: (text: string, run: Group[]) => Group[][],
): { text: string; redactions: number } {
	const text = normalizeSpokenText(input);
	const spans = splitIntoRuns(text, findGroups(text))
		.flatMap((run) => split(text, run))
		.flatMap(referenceFindCardSpans);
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

/**
 * D-109 fix round 1: the old redaction with each run's spans found by `finder` (the test's own model
 * of the ruling). With `referenceFindCardSpans` as the finder this is referenceRedactCardNumbers.
 */
export function referenceRedactWithFinder(
	input: string,
	finder: (text: string, run: Group[]) => Span[],
): { text: string; redactions: number } {
	const text = normalizeSpokenText(input);
	const spans = splitIntoRuns(text, findGroups(text)).flatMap((run) =>
		finder(text, run),
	);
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
