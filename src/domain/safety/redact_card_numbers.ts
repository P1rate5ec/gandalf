/**
 * Card-number redaction (R-15, T-08). A transcriber writes a spoken card number as
 * digits or digit words separated by spaces, dashes, dots or commas. We find runs of
 * such groups, Luhn-check each candidate window of 13-19 digits that starts and ends on
 * a group boundary, and replace it. Phone numbers (10-11 digits) and non-Luhn runs are
 * left alone. Known gaps: "double/triple" digit words, digits split by other words.
 */

export const CARD_REDACTION_MARK = "[card number removed]";
export const SECURITY_CODE_REDACTION_MARK = "[security code removed]";

const MIN_CARD_DIGITS = 13;
const MAX_CARD_DIGITS = 19;
const GROUP_PATTERN =
	/\d+|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/gi;
const GROUP_GAP = /^[ \t.,-]{1,3}$/;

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

type Group = { start: number; end: number; digits: string };
type Span = { start: number; end: number };

export function passesLuhn(digits: string): boolean {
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
		const digits = DIGIT_WORDS[raw.toLowerCase()] ?? raw;
		groups.push({
			start: match.index,
			end: match.index + raw.length,
			digits,
		});
	}
	return groups;
}

function splitIntoRuns(text: string, groups: Group[]): Group[][] {
	const runs: Group[][] = [];
	let current: Group[] = [];
	for (const group of groups) {
		const previous = current[current.length - 1];
		if (previous && !GROUP_GAP.test(text.slice(previous.end, group.start))) {
			runs.push(current);
			current = [];
		}
		current.push(group);
	}
	if (current.length > 0) runs.push(current);
	return runs;
}

/** Spans of Luhn-valid windows in one run: longest first, then earliest; recurse on both sides. */
function findCardSpans(run: Group[]): Span[] {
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
		...findCardSpans(run.slice(0, best.from)),
		{ start: first.start, end: last.end },
		...findCardSpans(run.slice(best.to + 1)),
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
export function redactCardNumbers(text: string): {
	text: string;
	redactions: number;
} {
	const spans = splitIntoRuns(text, findGroups(text)).flatMap(findCardSpans);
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
