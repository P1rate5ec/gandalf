import { normalizeSpokenText } from "./normalize_text.js";
import { SEPARATOR_WORDS } from "./redact_card_numbers.js";
import { cleanedView } from "./untrusted_text.js";

/**
 * Masking of phone numbers and emails in what an owner agent reads (owner tool server
 * specification, section 7, OW-27; security review findings F2 to F4 and N1). The text is put
 * through normalizeSpokenText and the RETURNED text is that normalised text with masks
 * applied, as redactCardNumbers does.
 *
 * Matching runs on the cleaner's view of the text (cleanedView): every character the
 * cleaner removes is absent and every line break it turns into a space is a space, so
 * masking is safe before or after cleaning, EXCEPT at the cleaner's 2,000-character
 * cap: a number cut by the cap can leave up to six digits when text is cleaned and
 * capped first. Callers must mask before capping (OW-35). A mask covers the matched
 * characters of the original text, removed ones between them included.
 *
 * Emails first (so digits inside one are not counted as a number): a local part (or a
 * quoted one), `@` or `%40`, and a dotted domain (`.`, or the ideographic full stop).
 * Then numbers: digit groups (digits, each with any combining marks after it, so keycaps
 * and accented or overlaid digits count, only the digits counted; digit words,
 * "double"/"triple" a digit word; a digit word may touch digits but not letters)
 * joined only by gaps of at most
 * MAX_GAP_CHARS: spaces, the card redaction's separator words, filler words, and runs
 * of punctuation or symbols that are either made only of . , / ( ) - (any length) or at
 * most MAX_SYMBOL_GAP long. A run holding MIN_MASKED_DIGITS digits or more is masked,
 * with a "+" or a bracketed area code just before it. "o" is a zero only inside a run.
 *
 * Known limits, by design: spoken emails, number words run together, digits split by
 * ordinary words are NOT masked. Over-masking, by design: dates, large prices, order
 * numbers and an IP-literal domain's digits ARE masked.
 */

export const MIN_MASKED_DIGITS = 7;
export const MAX_SYMBOL_GAP = 3;
export const NUMBER_MASK = "[number masked]";
export const EMAIL_MASK = "[email masked]";

const MAX_GAP_CHARS = 24;
const FILLER_WORDS = "um|umm|uh|uhh|uhm|er|erm|hmm";
const ROUND_ONE_SEPARATORS = /^[.,/()-]+$/;
const GAP_TOKEN = new RegExp(
	String.raw`\s+|(?<![\p{L}\p{N}])(?:${SEPARATOR_WORDS}|${FILLER_WORDS})(?![\p{L}\p{N}])|[\p{P}\p{S}]+`,
	"iuy",
);

const DIGIT_WORDS: Readonly<Record<string, string>> = {
	zero: "0",
	oh: "0",
	o: "0",
	nought: "0",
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
const GROUP = new RegExp(
	String.raw`(?:\d\p{M}*)+|(?<!\p{L})(?:(double|triple)\s+)?(${Object.keys(DIGIT_WORDS).join("|")})(?!\p{L})`,
	"giu",
);

const LOCAL_CHAR = String.raw`[\p{L}\p{M}\p{N}._%+-]`;
const LABEL = String.raw`[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{M}\p{N}])?`;
const TOP_LABEL = String.raw`\p{L}(?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{M}\p{N}])?`;
const DOT = String.raw`[.\u{3002}]`;
/** The local part starts where a run of its characters starts (linear time). */
const EMAIL = new RegExp(
	String.raw`(?:"[^"\\\r\n]{1,64}"|(?<!${LOCAL_CHAR})${LOCAL_CHAR}+)(?: ?@ ?|%40)(?:${LABEL}${DOT})+${TOP_LABEL}`,
	"giu",
);

const MARKS = /\p{M}/gu;

/** Stands in for an email's characters while numbers are found: neither digit nor gap. */
const BLANK = String.fromCharCode(0);

type Span = { start: number; end: number; mask: string };
type Group = {
	start: number;
	end: number;
	digits: string;
	insideOnly: boolean;
};

function findGroups(text: string): Group[] {
	const groups: Group[] = [];
	for (const match of text.matchAll(GROUP)) {
		const [raw, repeat, word] = match;
		const lower = word?.toLowerCase();
		const digit = lower === undefined ? "" : (DIGIT_WORDS[lower] ?? "");
		const times =
			repeat?.toLowerCase() === "triple" ? 3 : repeat !== undefined ? 2 : 1;
		groups.push({
			start: match.index,
			end: match.index + raw.length,
			digits: word === undefined ? raw.replace(MARKS, "") : digit.repeat(times),
			insideOnly: lower === "o",
		});
	}
	return groups;
}

function isGap(text: string, from: number, to: number): boolean {
	if (to - from > MAX_GAP_CHARS) return false;
	const gap = text.slice(from, to);
	GAP_TOKEN.lastIndex = 0;
	while (GAP_TOKEN.lastIndex < gap.length) {
		const token = GAP_TOKEN.exec(gap)?.[0];
		if (token === undefined) return false;
		const symbols = /^[\p{P}\p{S}]/u.test(token);
		if (
			symbols &&
			!ROUND_ONE_SEPARATORS.test(token) &&
			[...token].length > MAX_SYMBOL_GAP
		) {
			return false;
		}
	}
	return true;
}

/** Widens a run over a leading "+" and over a "(" whose ")" lies inside the run. */
function widenStart(text: string, start: number, end: number): number {
	for (;;) {
		const before = text[start - 1];
		const inside = text.slice(start, end);
		if (before === "+") start--;
		else if (before === "(" && inside.includes(")") && !inside.includes("("))
			start--;
		else return start;
	}
}

function runSpan(text: string, run: Group[]): Span | undefined {
	let first = 0;
	let last = run.length - 1;
	while (first <= last && run[first]?.insideOnly) first++;
	while (last >= first && run[last]?.insideOnly) last--;
	const kept = run.slice(first, last + 1);
	const digits = kept.reduce((sum, group) => sum + group.digits.length, 0);
	const head = kept[0];
	const tail = kept[kept.length - 1];
	if (digits < MIN_MASKED_DIGITS || !head || !tail) return undefined;
	return {
		start: widenStart(text, head.start, tail.end),
		end: tail.end,
		mask: NUMBER_MASK,
	};
}

function findNumberSpans(text: string): Span[] {
	const spans: Span[] = [];
	let run: Group[] = [];
	const close = () => {
		const span = runSpan(text, run);
		if (span) spans.push(span);
	};
	for (const group of findGroups(text)) {
		const previous = run[run.length - 1];
		if (previous && !isGap(text, previous.end, group.start)) {
			close();
			run = [];
		}
		run.push(group);
	}
	close();
	return spans;
}

/** Normalised text with emails and phone-like digit runs masked; `masked` counts both. */
export function maskContactData(input: string): {
	text: string;
	masked: number;
} {
	const text = normalizeSpokenText(input);
	const view = cleanedView(text);
	const emails: Span[] = [...view.text.matchAll(EMAIL)].map((match) => ({
		start: match.index,
		end: match.index + match[0].length,
		mask: EMAIL_MASK,
	}));
	let withoutEmails = "";
	let cursor = 0;
	for (const email of emails) {
		withoutEmails += view.text.slice(cursor, email.start);
		withoutEmails += BLANK.repeat(email.end - email.start);
		cursor = email.end;
	}
	withoutEmails += view.text.slice(cursor);
	const spans = [...emails, ...findNumberSpans(withoutEmails)].sort(
		(a, b) => a.start - b.start,
	);
	let output = "";
	let from = 0;
	for (const span of spans) {
		const start = view.starts[span.start] ?? from;
		output += text.slice(from, start) + span.mask;
		from = view.ends[span.end - 1] ?? start;
	}
	output += text.slice(from);
	return { text: output, masked: spans.length };
}

/** A stored phone number: only its last two digits, or fully masked under seven digits. */
export function maskPhoneField(
	value: string | null | undefined,
): string | null {
	if (value === null || value === undefined || value === "") return null;
	const digits = normalizeSpokenText(value).replace(/\D/g, "");
	if (digits.length < MIN_MASKED_DIGITS) return NUMBER_MASK;
	return `[number ending ${digits.slice(-2)}]`;
}

/** A stored email: always fully masked, whatever its shape. */
export function maskEmailField(
	value: string | null | undefined,
): string | null {
	if (value === null || value === undefined || value === "") return null;
	return EMAIL_MASK;
}
