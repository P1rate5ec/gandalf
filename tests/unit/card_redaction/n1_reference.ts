// Sweep C, N1: the card redaction as it was BEFORE the fix (src/domain/safety/redact_card_numbers.ts
// in the tree at fba2d3c), kept here only as the reference the equivalence proofs compare against
// (n1_redaction_equivalence.test.ts). Copied unchanged apart from the two renamed functions
// (`referenceFindCardSpans`, `referenceRedactCardNumbers`), the dropped `export` of the rest and
// the formatter's line breaks. The models of the rulings that change it on purpose (D-109, D-118,
// D-119, D-126) are added below the old code and never change it.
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
 * D-118 and D-119, on top of D-109: spans of one run under the phone ruling. No phone: the old
 * finder. A complete phone said with phone words: a window may hold the whole phone, starting at
 * its first group or right after its leading 1 / +cc group, when the window passes Luhn (no
 * brand-shape test), and it may end inside an ASCII digit group. A window that starts inside the
 * phone, or takes only part of it, is refused. Among the windows allowed, the old rule picks:
 * longest, then earliest, then the same on each side.
 */
const PHONE_LEAD =
	/\b(?:numbers?|phone|cell(?:phone)?|mobile|call|text|reach|contact)\b[^\d.!?;]{0,24}$/i;
const CARD_WORDS =
	/\b(?:cards?|visa|master\s*card|amex|american\s+express|discover|credit|debit|cvv2?|cvc2?|cid|security\s+code|expir\w*)\b/i;
const NANP = /^[2-9]\d\d[2-9]\d{6}$/;

function phoneGroups(text: string, run: readonly Group[]): number {
	const head = run[0];
	if (head === undefined || CARD_WORDS.test(text)) return 0;
	const before = text.slice(0, head.start);
	if (!PHONE_LEAD.test(before)) return 0;
	const groups: string[] = [];
	for (const group of run.slice(0, 4)) {
		if (!/^\d+$/.test(text.slice(group.start, group.end))) break;
		groups.push(group.digits);
	}
	const [a = "", b = "", c = "", d = ""] = groups;
	const nanp = (...parts: string[]) =>
		parts.map((part) => part.length).join("-") === "3-3-4" &&
		NANP.test(parts.join(""));
	if (before.endsWith("+")) {
		if (a.length >= 8 && a.length <= 12) return 1;
		return a.length <= 2 && nanp(b, c, d) ? 4 : 0;
	}
	if (NANP.test(a)) return 1;
	if (a.length === 11 && a.startsWith("1") && NANP.test(a.slice(1))) return 1;
	if (nanp(a, b, c)) return 3;
	return a === "1" && nanp(b, c, d) ? 4 : 0;
}

function spansUnderRuling(
	text: string,
	run: Group[],
	phone: number,
	lead: number,
): Span[] {
	const phoneDigits = run
		.slice(0, phone)
		.reduce((sum, group) => sum + group.digits.length, 0);
	const leadDigits = lead === 1 ? (run[0]?.digits.length ?? 0) : 0;
	let best:
		| { from: number; to: number; take: number; count: number }
		| undefined;
	for (let from = 0; from < run.length; from++) {
		const holdsPhone = from === 0 || (lead === 1 && from === 1);
		if (!holdsPhone && from < phone) continue;
		let digits = "";
		for (let to = from; to < run.length; to++) {
			const group = run[to];
			if (group === undefined) break;
			const room = 19 - digits.length;
			if (room <= 0) break;
			const ascii = text.slice(group.start, group.end) === group.digits;
			const limit = Math.min(group.digits.length, room);
			const takes = ascii
				? Array.from({ length: limit }, (_v, index) => index + 1)
				: group.digits.length <= room
					? [group.digits.length]
					: [];
			for (const take of takes) {
				const window = digits + group.digits.slice(0, take);
				if (window.length < 13 || (best && window.length <= best.count))
					continue;
				const need =
					from >= phone
						? 0
						: from === 0
							? phoneDigits
							: phoneDigits - leadDigits;
				if (window.length < need || !passesLuhn(window)) continue;
				best = { from, to, take, count: window.length };
			}
			if (group.digits.length > room) break;
			digits += group.digits;
		}
	}
	if (best === undefined) return [];
	const first = run[best.from];
	const last = run[best.to];
	if (first === undefined || last === undefined) return [];
	const end =
		best.take === last.digits.length ? last.end : last.start + best.take;
	const right =
		best.take < last.digits.length
			? [
					{
						start: last.start + best.take,
						end: last.end,
						digits: last.digits.slice(best.take),
					},
					...run.slice(best.to + 1),
				]
			: run.slice(best.to + 1);
	return [
		...(best.from >= phone
			? spansUnderRuling(text, run.slice(0, best.from), phone, lead)
			: []),
		{ start: first.start, end },
		...referenceFindCardSpans(right),
	];
}

/** One run's spans under D-109 as amended by D-118 and D-119. */
export function referenceSpansByRuling(text: string, run: Group[]): Span[] {
	const phone = phoneGroups(text, run);
	if (phone === 0) return referenceFindCardSpans(run);
	return spansUnderRuling(text, run, phone, phone === 4 ? 1 : 0);
}

/**
 * D-126 (fail closed): after a mark, any digit run the masked window touches or that continues it
 * is masked too, so no digit is left beside the mark. In this model the digits that continue a
 * window are the rest of its run: the groups `splitIntoRuns` joins to it (spaces, dashes, dots,
 * commas, slashes, the separator words, digit words, and full-width digits once normalised). A run
 * with any span is therefore masked from its first span's start to the run's end, under one mark.
 * The digits of the run before that start (a phone the ruling keeps) stay.
 */
export function referenceContinued(
	run: readonly Group[],
	spans: readonly Span[],
): Span[] {
	const last = run[run.length - 1];
	if (spans.length === 0 || last === undefined) return [];
	const start = Math.min(...spans.map((span) => span.start));
	return [{ start, end: last.end }];
}

/** The old finder on one run, as a `finder` for referenceRedactWithFinder (no phone ruling). */
export function referenceOldFinder(_text: string, run: Group[]): Span[] {
	return referenceFindCardSpans(run);
}

/** D-109's phone test of this model: the number of the run's leading groups that are a complete phone. */
export function referencePhoneGroups(
	text: string,
	run: readonly Group[],
): number {
	return phoneGroups(text, run);
}

/**
 * D-109 fix round 1, then D-126: the old redaction with each run's spans found by `finder` (the
 * test's own model of the ruling), then continued to the end of the run (referenceContinued). With
 * `referenceOldFinder` this is referenceRedactCardNumbers with D-126's continuation; with
 * `referenceSpansByRuling`, it is D-118, D-119 and D-126.
 */
export function referenceRedactWithFinder(
	input: string,
	finder: (text: string, run: Group[]) => Span[],
): { text: string; redactions: number } {
	const text = normalizeSpokenText(input);
	const spans = splitIntoRuns(text, findGroups(text)).flatMap((run) =>
		referenceContinued(run, finder(text, run)),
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
