import {
	hasCardWords,
	type PhoneShape,
	phoneAt,
	phoneStartAllowed,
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
 * D-109, as amended by D-118 and D-119 (fix round 1): a complete phone said with phone words
 * ("call me at 416 555 0101") at the start of a run is atomic (complete_phone.ts). In that run a
 * window may hold all of the phone, from its first digit or right after its 1 / +cc (spaced or run
 * together), or none of it; every window is judged on Luhn alone, and it may end inside a group of
 * ASCII digits (the rest of that group is screened again with the groups after it). A window that
 * starts inside the phone, or takes only part of it, is never taken. A run with no phone is
 * screened exactly as before.
 *
 * D-126 (round 2, fail closed): no digit is left beside a mark. A run with a window is masked from
 * the window's start to the run's end under one mark (a glued group of 20 or more digits that
 * holds a window, or of 14 or more with card words in the text, from the group's start), so `redactions` counts marks; across turns the current
 * turn's leading run goes whole, and it also goes when the previous turn ends with a mark.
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

/** A window removed: its digits, and whether it is made of whole groups. */
export interface CardWindow {
	readonly digits: string;
	readonly whole: boolean;
}

/** A span to redact, and the window it removes. */
type Cut = Span & CardWindow;

/**
 * D-126: a glued group longer than any card that holds a window keeps no digit of it. A group of a
 * card's length is searched inside only when card words are in the text: on its own, a number of
 * 14 to 19 digits that fails Luhn is no card (as before).
 */
const GLUED_DIGITS = MAX_CARD_DIGITS + 1;

function isGlued(group: Group, cardWords: boolean): boolean {
	const { length } = group.digits;
	return length >= GLUED_DIGITS || (cardWords && length > MIN_CARD_DIGITS);
}

/** One run's mark and the windows under it. */
interface RunMask {
	readonly span: Span;
	readonly windows: readonly CardWindow[];
}

/**
 * The longest Luhn window of 13 to 19 digits that starts earliest inside a glued group of ASCII
 * digits; undefined when it holds none. Linear in the group's length.
 */
function gluedWindow(
	text: string,
	group: Group,
	cardWords: boolean,
): CardWindow | undefined {
	const { digits } = group;
	if (!isGlued(group, cardWords) || !isAscii(text, group)) return undefined;
	for (let start = 0; start + MIN_CARD_DIGITS <= digits.length; start++)
		for (
			let end = Math.min(digits.length, start + MAX_CARD_DIGITS);
			end >= start + MIN_CARD_DIGITS;
			end--
		) {
			const window = digits.slice(start, end);
			if (passesLuhn(window)) return { digits: window, whole: false };
		}
	return undefined;
}

/**
 * The mark of every run of `text`, a complete phone at a run's start kept atomic. D-126 (fail
 * closed): after a mark, the digits that continue the masked window are masked too. In one text
 * they are the rest of its run (the groups the run finder joins: spaces, dashes, dots, commas,
 * slashes, separator words, digit words, full-width digits once normalised), so a run with any
 * window is masked from the first window's start (or the start of a glued group that holds one) to
 * the run's end, under one mark. The digits of the run before that start (a phone kept whole) stay.
 */
function masksOf(text: string): RunMask[] {
	const cardWords = hasCardWords(text);
	const masks: RunMask[] = [];
	for (const run of splitIntoRuns(text, findGroups(text))) {
		const phone = phoneAt(text, run, cardWords);
		const cuts: Cut[] =
			phone.groups === 0 ? groupCuts(run) : phoneCuts(text, run, phone);
		let start = cuts[0]?.start ?? Number.POSITIVE_INFINITY;
		const windows: CardWindow[] = cuts.map(({ digits, whole }) => ({
			digits,
			whole,
		}));
		for (const group of run) {
			if (group.start >= start) break;
			const glued = gluedWindow(text, group, cardWords);
			if (glued === undefined) continue;
			start = group.start;
			windows.push(glued);
		}
		const last = run[run.length - 1];
		if (last !== undefined && windows.length > 0)
			masks.push({ span: { start, end: last.end }, windows });
	}
	return masks;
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
function windowEnd(run: readonly Group[], from: number, count: number): number {
	let digits = "";
	for (let to = from; to < run.length; to++) {
		digits += run[to]?.digits ?? "";
		if (digits.length > count) return -1;
		if (digits.length === count) return passesLuhn(digits) ? to : -1;
	}
	return -1;
}

/**
 * Cuts of Luhn-valid windows in one run with no phone, in text order. The rule is unchanged: the
 * longest window wins, then the earliest, and the same rule then holds on the groups left of it
 * and right of it. N1: found in one pass per card length, longest first, each pass from the left,
 * taking a window when none of its groups is already in a taken one. That picks the same windows
 * as scanning the run for its best window and then each side again, without scanning any group
 * more than once per length, so the work grows with the run's length and not with its square.
 */
function groupCuts(run: readonly Group[]): Cut[] {
	const taken = new Uint8Array(run.length); // 1: the group is inside a taken window
	const lastOf = new Int32Array(run.length).fill(-1); // by first group: the window's last group
	for (let count = MAX_CARD_DIGITS; count >= MIN_CARD_DIGITS; count--) {
		for (let from = 0; from < run.length; from++) {
			if (taken[from] === 1) continue;
			const to = windowEnd(run, from, count);
			if (to < 0 || taken.subarray(from, to + 1).includes(1)) continue;
			taken.fill(1, from, to + 1);
			lastOf[from] = to;
		}
	}
	const cuts: Cut[] = [];
	for (let from = 0; from < run.length; from++) {
		const to = lastOf[from] ?? -1;
		const first = run[from];
		const last = run[to];
		if (first && last)
			cuts.push({
				start: first.start,
				end: last.end,
				whole: true,
				digits: run
					.slice(from, to + 1)
					.map((group) => group.digits)
					.join(""),
			});
	}
	return cuts;
}

/**
 * Spans of Luhn-valid windows in one run with no phone, in text order (the cuts without their
 * digits). Exported for the proofs (tests/unit/card_redaction/).
 */
export function findCardSpans(run: readonly Group[]): Span[] {
	return groupCuts(run).map(({ start, end }) => ({ start, end }));
}

/** A window that starts `skip` digits into group `from` and ends `take` digits into group `to`. */
interface Pick {
	from: number;
	skip: number;
	to: number;
	take: number;
	digits: string;
}

/** Digit offsets into a group (that begins `before` digits into the phone) where a window may start. */
function startsIn(phone: PhoneShape, before: number, length: number): number[] {
	const skips: number[] = [];
	for (let skip = 0; skip < length; skip++)
		if (phoneStartAllowed(phone, before + skip)) skips.push(skip);
	return skips;
}

/** A group written as ASCII digits: a window may end inside it (D-118). */
function isAscii(text: string, group: Group): boolean {
	return text.slice(group.start, group.end) === group.digits;
}

/**
 * The longest Luhn window that starts `skip` digits into group `from` of `run` and is longer than
 * `best`, ending at any digit of an ASCII group or at the end of any other; `best` when none is.
 */
function longestFrom(
	text: string,
	run: readonly Group[],
	from: number,
	skip: number,
	best: Pick | undefined,
): Pick | undefined {
	let found = best;
	let digits = "";
	for (let to = from; to < run.length; to++) {
		const group = run[to];
		if (group === undefined) break;
		const offset = to === from ? skip : 0;
		const room = MAX_CARD_DIGITS - digits.length;
		if (room <= 0) break;
		const rest = group.digits.slice(offset);
		const most = Math.min(rest.length, room);
		for (
			let take = isAscii(text, group) ? 1 : rest.length;
			take <= most;
			take++
		) {
			const count = digits.length + take;
			if (count < MIN_CARD_DIGITS || (found && count <= found.digits.length))
				continue;
			const window = digits + rest.slice(0, take);
			if (passesLuhn(window))
				found = { from, skip, to, take: offset + take, digits: window };
		}
		if (rest.length > room) break;
		digits += rest;
	}
	return found;
}

/**
 * Cuts of one run whose first `phone.groups` groups are a complete phone (D-109, D-118, D-119): a
 * window may start at the phone's first digit or right after its 1 / +cc, or at any group after
 * the phone; it is taken on Luhn alone, longest first, then earliest. No phone shape holds 13
 * digits, so a window from the phone always holds all of it. The groups left of a window after
 * the phone are screened again by this rule; the digits right of any window, by the rule with no
 * phone. Each step's left part holds no window as long as the one taken, so the steps are at most
 * seven and the work stays linear.
 */
function phoneCuts(
	text: string,
	run: readonly Group[],
	phone: PhoneShape,
): Cut[] {
	let best: Pick | undefined;
	let before = 0;
	for (let from = 0; from < run.length; from++) {
		const group = run[from];
		if (group === undefined) break;
		const skips =
			from < phone.groups ? startsIn(phone, before, group.digits.length) : [0];
		for (const skip of skips) best = longestFrom(text, run, from, skip, best);
		before += group.digits.length;
	}
	if (best === undefined) return [];
	const first = run[best.from];
	const last = run[best.to];
	if (first === undefined || last === undefined) return [];
	const whole = best.take === last.digits.length;
	const right = whole
		? run.slice(best.to + 1)
		: [
				{
					start: last.start + best.take,
					end: last.end,
					digits: last.digits.slice(best.take),
				},
				...run.slice(best.to + 1),
			];
	return [
		...(best.from >= phone.groups
			? phoneCuts(text, run.slice(0, best.from), phone)
			: []),
		{
			start: first.start + best.skip,
			end: whole ? last.end : last.start + best.take,
			digits: best.digits,
			whole: whole && best.skip === 0,
		},
		...groupCuts(right),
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
export function redactCardNumbers(input: string): {
	text: string;
	redactions: number;
} {
	const text = normalizeSpokenText(input);
	const spans = masksOf(text).map((mask) => mask.span);
	if (spans.length === 0) return { text, redactions: 0 };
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

/** Each Luhn-valid window under a mark `redactCardNumbers` puts in `input`. */
export function cardNumbersIn(input: string): CardWindow[] {
	return masksOf(normalizeSpokenText(input)).flatMap((mask) => mask.windows);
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
 * normalised with their part replaced by CARD_REDACTION_MARK (redactions = 1). D-126: the
 * current turn's leading run is masked whole, and is masked too (previous unchanged) when the
 * previous turn ends with a mark.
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
):
	| { previous: string; current: string; digits: string; whole: boolean }
	| undefined {
	const before = normalizeSpokenText(previous);
	const after = normalizeSpokenText(current);
	const head = splitIntoRuns(after, findGroups(after))[0];
	const headStart = head?.[0];
	const headEnd = head?.at(-1);
	if (!head || !headStart || !headEnd) return undefined;
	if (!EDGE_FILLER.test(after.slice(0, headStart.start))) return undefined;
	// D-126: the current turn's leading run continues the masked run, so all of it goes.
	const masked = `${after.slice(0, headStart.start)}${CARD_REDACTION_MARK}${after.slice(headEnd.end)}`;
	const tail = splitIntoRuns(before, findGroups(before)).at(-1);
	const tailEnd = tail?.at(-1);
	const cardWords = hasCardWords(before) || hasCardWords(after);
	const window =
		tail && tailEnd && EDGE_FILLER.test(before.slice(tailEnd.end))
			? windowAcross(before, after, tail, head, cardWords)
			: undefined;
	if (window !== undefined) {
		const cutFrom = tail?.[window.from];
		if (!cutFrom || !tailEnd) return undefined;
		return {
			previous: `${before.slice(0, cutFrom.start + window.skip)}${CARD_REDACTION_MARK}${before.slice(tailEnd.end)}`,
			current: masked,
			digits: window.digits,
			whole:
				window.skip === 0 && window.take === head[window.to]?.digits.length,
		};
	}
	// D-126: the previous turn ends with a mark, so the current turn's leading run continues it.
	const mark = before.lastIndexOf(CARD_REDACTION_MARK);
	if (
		mark >= 0 &&
		EDGE_FILLER.test(before.slice(mark + CARD_REDACTION_MARK.length))
	)
		return { previous: before, current: masked, digits: "", whole: false };
	return undefined;
}

/** The Luhn window across the tail of `before` and the head of `after`; undefined when none is. */
function windowAcross(
	before: string,
	after: string,
	tail: readonly Group[],
	head: readonly Group[],
	cardWords: boolean,
): Pick | undefined {
	// A complete phone at the tail's start is atomic (D-109, D-118, D-119): a window starts at its
	// first digit, right after its 1 / +cc, or after it; and may end inside an ASCII group.
	const phone = phoneAt(before, tail, cardWords);
	return acrossFrom(after, head, tailStarts(tail, phone), phone, cardWords);
}

/** Where in the tail a window across turns may start, earliest first, with the tail's digits from there. */
function tailStarts(
	tail: readonly Group[],
	phone: PhoneShape,
): { from: number; skip: number; digits: string }[] {
	// Only the last groups can start a window (at most 19 digits, and at most 3 skipped after a +cc).
	const total = tail.reduce((sum, group) => sum + group.digits.length, 0);
	const starts: { from: number; skip: number; digits: string }[] = [];
	let suffix = "";
	for (let from = tail.length - 1; from >= 0; from--) {
		const group = tail[from];
		if (group === undefined) break;
		suffix = group.digits + suffix;
		const skips =
			from >= phone.groups
				? [0]
				: startsIn(phone, total - suffix.length, group.digits.length);
		for (const skip of skips.reverse())
			if (suffix.length - skip < MAX_CARD_DIGITS)
				starts.push({ from, skip, digits: suffix.slice(skip) });
		if (suffix.length > MAX_CARD_DIGITS + 3) break;
	}
	return starts.reverse();
}

/**
 * The longest Luhn window of 13 to 19 digits made of a tail start's digits and the head's first
 * groups (the earliest start of that length). With a phone in the tail a window may end inside an
 * ASCII group of the head; with none, only where a group ends (as before).
 */
function acrossFrom(
	after: string,
	head: readonly Group[],
	starts: readonly { from: number; skip: number; digits: string }[],
	phone: PhoneShape,
	cardWords: boolean,
): Pick | undefined {
	let best: Pick | undefined;
	for (const { from, skip, digits: tailDigits } of starts) {
		let digits = tailDigits;
		for (let to = 0; to < head.length; to++) {
			const group = head[to];
			if (group === undefined) break;
			const room = MAX_CARD_DIGITS - digits.length;
			if (room <= 0) break;
			// With a phone in the tail, or in a glued group, a window may end inside an ASCII group.
			const inside =
				(phone.groups > 0 || isGlued(group, cardWords)) &&
				isAscii(after, group);
			const most = Math.min(group.digits.length, room);
			for (let take = inside ? 1 : group.digits.length; take <= most; take++) {
				const count = digits.length + take;
				if (count < MIN_CARD_DIGITS || (best && count <= best.digits.length))
					continue;
				const window = digits + group.digits.slice(0, take);
				if (passesLuhn(window)) best = { from, skip, to, take, digits: window };
			}
			if (group.digits.length > room) break;
			digits += group.digits;
		}
	}
	return best;
}
