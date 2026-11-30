import { isCardShaped } from "./card_brands.js";
import { passesLuhn } from "./luhn.js";

/*
 * RD-2 (D-132, D-133): the one rule set for card digits, in every path. The spec is
 * docs/design/2026-11-30-redaction-v2-rules.md; section 2 defines the words used here, section 3
 * the rules (A to F cited below).
 *
 * The input is a list of items in the order they came: one text (T1), two turns (T2), every
 * input of a call (the live trail and the provider guard), or the note's caller fields. Each
 * item's text must already be in normal form (normalizeSpokenText). The steps:
 *
 *   1. read each item's digit groups (digits, digit words, CJK numerals; count words dropped);
 *   2. cut each item into separator-runs, join them into runs (word join, item join, asides);
 *   3. find the complete phones of each separator-run;
 *   4. take Luhn windows (rule A), dropping some against a phone (rule B);
 *   5. mask each taken window, its continuation (C), the phones it touches (D), rounded to whole
 *      groups (E), and windows found with short joined items left out (the second join).
 *
 * Nothing here keeps digits after it returns, logs, or stores anything.
 */

export const CARD_MARK = "[card number removed]";

export type ItemKind = "speech" | "keypad" | "field";

export interface ItemIn {
	/** In normal form. */
	readonly text: string;
	readonly kind: ItemKind;
}

export interface Span {
	readonly start: number;
	readonly end: number;
}

export interface ItemOut {
	/** Text spans to replace with the mark (a "+" or "(" that opens it included). */
	readonly spans: readonly Span[];
	/** It holds a digit of a taken window (the security-code rule asks for a card in the text). */
	readonly windowed: boolean;
	/** A complete phone in it was masked whole (rule D). */
	readonly phone_masked: boolean;
	/** Its digits as read, in order. */
	readonly digits: string;
}

export interface CardFound {
	readonly digits: string;
	/** The items that hold its digits. */
	readonly items: readonly number[];
	/** It is exactly the digits of those items, whole. */
	readonly whole: boolean;
	/**
	 * It may name a card to withdraw, as main named one (RD-2 leaves naming as it is): it starts
	 * where a card may begin (a run's first digit or a group of four or more, zeros skipped) and
	 * joins no digits across ordinary words unless card words are said.
	 */
	readonly named: boolean;
}

export interface Screen {
	readonly items: readonly ItemOut[];
	/** Card-shaped taken windows. */
	readonly cards: readonly CardFound[];
	/** The first item a later item can still join (the live trail drops those before it). */
	readonly live_from: number;
	/** Rule K's two facts about the last item (how a lone 1 or 2 key is read). */
	readonly last: LastItem;
}

export interface LastItem {
	/** (a) A card-shaped window taken here ends at the last digit of an earlier item. */
	readonly card_before: boolean;
	/** Not (b): a card-shaped window that ends at its last digit starts where a card may begin. */
	readonly completes_card: boolean;
}

export interface ScreenOptions {
	/** Card words were live before the first item (the trail dropped the items that said them). */
	readonly card_live?: boolean;
	/** The second join (rc-a). Off for the note, whose fields always join. */
	readonly second_join?: boolean;
}

const MIN_WINDOW = 13;
const MAX_WINDOW = 19;
/** Rule 3: continuation stays within 19 digits of the window's start (and of its end, back). */
const REACH = 19;
const GAP_CHARS = 24;
const LEAD_IN_CHARS = 40;
const WORD_JOIN_DIGITS = 4;
const SHORT_DIGITS = 2;
const QUIET_ITEMS = 8;
/** E: a glued group this long goes whole. */
const GLUED_WHOLE = 20;
/** How far a drop check looks for taken windows that cover a candidate's digits. */
const COVER_LOOK = 2 * MAX_WINDOW + REACH;

const DIGIT_WORDS = "zero|oh|one|two|three|four|five|six|seven|eight|nine";
const CJK_DIGITS = "〇零一二三四五六七八九";
export const SEPARATOR_WORDS =
	"dash|hyphen|slash|dot|point|and|then|space|comma|ext|extension|x";
export const FILLER_WORDS = "uh|um|er|ah|hmm";
/** One character or one word at a time: a repeat inside this repeat would take exponential time. */
export const SEPARATOR_CHARS = String.raw`\s.,\-/_·:;()`;
const SEPARATOR_GAP = new RegExp(
	String.raw`^(?:[${SEPARATOR_CHARS}]|\b(?:${SEPARATOR_WORDS}|${FILLER_WORDS})\b)*$`,
	"i",
);
const EDGE_WORDS = `so|okay|ok|yes|yeah|it's|it’s|its|it is|is|and the rest is|the rest is|rest is|next`;
const EDGE_FILLER = new RegExp(
	String.raw`^(?:[${SEPARATOR_CHARS}!?*#]|\b(?:${SEPARATOR_WORDS}|${FILLER_WORDS}|${EDGE_WORDS})\b)*$`,
	"i",
);
const LEAD_IN = new RegExp(
	String.raw`^(?:[${SEPARATOR_CHARS}!?*#]|\b(?:${SEPARATOR_WORDS}|${FILLER_WORDS}|${EDGE_WORDS}|right|now|are|that's|that’s|the|rest|of it|last|second|third|final|part|bit|digits?|numbers|please|thanks|thank you)\b)*$`,
	"i",
);
const CARD_WORD = /\b(?:card|visa|mastercard|amex|credit|debit)\b/i;
/**
 * rc-b, main's `isCount` only (build 1 ruling 7): "the last four is ...". A digit word straight
 * after one of these words, alone in its separator-run, is a count while card words are live.
 */
const COUNT_AFTER = /\b(?:last|next|first|other|final)\s+$/i;

const TOKEN = new RegExp(
	String.raw`\b(?:double|triple)\s+(?:${DIGIT_WORDS})\b|\b(?:${DIGIT_WORDS})+\d+|\d+(?:${DIGIT_WORDS})+\b|\b(?:${DIGIT_WORDS})\b|\d+|[${CJK_DIGITS}]+`,
	"gi",
);
const WORD_DIGIT: Readonly<Record<string, string>> = {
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
const SPELLED = new RegExp(DIGIT_WORDS, "gi");
const SPELLED_WORD = new RegExp(String.raw`\b(?:${DIGIT_WORDS})\b`, "gi");

function digitsOfToken(raw: string): string {
	const first = raw[0] ?? "";
	if (CJK_DIGITS.includes(first)) return [...raw].map(cjk).join("");
	const lower = raw.toLowerCase();
	const repeat = lower.startsWith("triple")
		? 3
		: lower.startsWith("double")
			? 2
			: 1;
	if (repeat > 1) {
		const word = lower.replace(/^(?:double|triple)\s+/, "");
		return (WORD_DIGIT[word] ?? "").repeat(repeat);
	}
	return lower.replace(SPELLED, (word) => WORD_DIGIT[word] ?? "");
}

function cjk(char: string): string {
	const index = CJK_DIGITS.indexOf(char);
	// 〇 and 零 are both zero.
	return index <= 1 ? "0" : String(index - 1);
}

/** The text of a mark has no digit, and its "card" is no caller's word. */
export function hasCardWord(text: string): boolean {
	return CARD_WORD.test(text.replaceAll(CARD_MARK, " "));
}

interface Token {
	readonly start: number;
	readonly end: number;
	readonly digits: string;
}

/** Digit groups of one item; count words (rc-b) are no digits while card words are live. */
function tokensOf(text: string, cardLive: boolean): Token[] {
	const all: (Token & { word: boolean })[] = [];
	// "_" is a separator (section 2), so it ends a digit word as a space does (finding 7); the
	// same length, so every index holds.
	for (const match of text.replaceAll("_", " ").matchAll(TOKEN)) {
		const digits = digitsOfToken(match[0]);
		if (digits === "") continue;
		all.push({
			start: match.index,
			end: match.index + match[0].length,
			digits,
			word: /^[a-z]+$/i.test(match[0]) && digits.length === 1,
		});
	}
	if (!cardLive || all.length === 0) return all;
	// A word other than a separator, or the item's end, follows it before any other digit.
	const counts = all.map((token, index) => {
		if (!token.word) return false;
		if (
			!COUNT_AFTER.test(text.slice(Math.max(0, token.start - 12), token.start))
		)
			return false;
		const next = all[index + 1];
		return next === undefined || !separates(text.slice(token.end, next.start));
	});
	return all.filter((_token, index) => !counts[index]);
}

function separates(gap: string): boolean {
	return gap.length <= GAP_CHARS && SEPARATOR_GAP.test(gap);
}

/** Separator-runs: groups with nothing but the separator list between them. */
function separatorRuns(text: string, tokens: readonly Token[]): Token[][] {
	const runs: Token[][] = [];
	for (const token of tokens) {
		const run = runs.at(-1);
		const last = run?.at(-1);
		if (
			run !== undefined &&
			last !== undefined &&
			separates(text.slice(last.end, token.start))
		)
			run.push(token);
		else runs.push([token]);
	}
	return runs;
}

const digitCount = (tokens: readonly Token[]): number =>
	tokens.reduce((sum, token) => sum + token.digits.length, 0);

interface Group {
	readonly item: number;
	readonly token: Token;
	/** Its first digit's index in the run. */
	readonly at: number;
	readonly seg: number;
	phone: number;
}

type Link = "start" | "item" | "word";

interface Seg {
	readonly item: number;
	readonly first: number;
	last: number;
	readonly link: Link;
}

interface Phone {
	/** First and last digit, lead included. */
	readonly a: number;
	readonly b: number;
	/** Digits right after the lead. */
	readonly after: readonly number[];
	/** Where its groups start. */
	readonly starts: ReadonlySet<number>;
	readonly groups: readonly number[];
}

interface Run {
	readonly groups: Group[];
	readonly segs: Seg[];
	/** Items of 1 or 2 digits that joined (rc-a, the second join). */
	readonly short: Set<number>;
	digits: string;
}

function newRun(): Run {
	return { groups: [], segs: [], short: new Set(), digits: "" };
}

function addSeg(
	run: Run,
	item: number,
	tokens: readonly Token[],
	link: Link,
): void {
	const seg = run.segs.length;
	const first = run.groups.length;
	for (const token of tokens) {
		run.groups.push({ item, token, at: run.digits.length, seg, phone: -1 });
		run.digits += token.digits;
	}
	run.segs.push({ item, first, last: run.groups.length - 1, link });
}

/** Items joined into runs (section 2: word join, item join, asides). */
function runsOf(
	items: readonly ItemIn[],
	options: ScreenOptions,
): { runs: Run[]; liveFrom: number } {
	const runs: Run[] = [];
	let current: Run | undefined;
	let currentFirst = -1;
	let card = false;
	/** Card words in digit-free items since the last item with digits (or before the first item). */
	let pending = options.card_live === true;
	let quiet = 0;
	let lastDigits = -1;
	items.forEach((item, index) => {
		const own = hasCardWord(item.text);
		const live = card || own || pending;
		const tokens = tokensOf(item.text, live);
		const first = tokens[0];
		if (first === undefined) {
			quiet++;
			if (own) pending = true;
			if (quiet >= QUIET_ITEMS) {
				current = undefined;
				card = false;
				pending = false;
			}
			return;
		}
		const segs = separatorRuns(item.text, tokens);
		const digits = digitCount(tokens);
		// Main's `ledIn`: a count before the first digit is lead-in (every digit word there is one).
		const prefix = item.text.slice(0, first.start).replace(SPELLED_WORD, "");
		const joins =
			current !== undefined &&
			(item.kind !== "speech" ||
				(prefix.length <= GAP_CHARS && EDGE_FILLER.test(prefix)) ||
				(live && prefix.length <= LEAD_IN_CHARS && LEAD_IN.test(prefix)) ||
				// Item join, case 4 (finding 1, main's S-1 aside about a card): 1 or 2 digits with a
				// card word join the run when card words were live before and its card is not
				// complete (so "the card fee is 25" after a whole card stays its own).
				(digits <= SHORT_DIGITS &&
					own &&
					(card || pending) &&
					!holdsCardShaped(current.digits)));
		if (!joins && current !== undefined && digits <= SHORT_DIGITS && !own) {
			// rc-a: an aside neither joins the run nor breaks it.
			for (const seg of segs) {
				const run = newRun();
				addSeg(run, index, seg, "start");
				runs.push(run);
			}
			quiet++;
			return;
		}
		quiet = 0;
		lastDigits = index;
		let run: Run;
		const [head, ...rest] = segs;
		if (head === undefined) return;
		if (joins && current !== undefined) {
			run = current;
			addSeg(run, index, head, "item");
			card = live;
		} else {
			run = newRun();
			runs.push(run);
			addSeg(run, index, head, "start");
			currentFirst = index;
			card = own || pending;
		}
		pending = false;
		let previous = head;
		for (const seg of rest) {
			if (
				digitCount(previous) >= WORD_JOIN_DIGITS &&
				digitCount(seg) >= WORD_JOIN_DIGITS
			)
				addSeg(run, index, seg, "word");
			else {
				run = newRun();
				runs.push(run);
				addSeg(run, index, seg, "start");
				currentFirst = index;
			}
			previous = seg;
		}
		current = run;
	});
	for (const run of runs) shortItemsOf(run);
	let liveFrom = current === undefined ? lastDigits + 1 : currentFirst;
	// Digit-free items just before it may hold the card words still live.
	while (liveFrom > 0 && current !== undefined) {
		const before = items[liveFrom - 1];
		if (before === undefined || tokensOf(before.text, true).length > 0) break;
		liveFrom--;
	}
	return { runs, liveFrom: Math.max(0, liveFrom) };
}

/** A card-shaped window anywhere in these digits (finding 1: the run's card is complete). */
function holdsCardShaped(digits: string): boolean {
	for (let s = 0; s + MIN_WINDOW <= digits.length; s++)
		for (
			let e = s + MIN_WINDOW;
			e <= Math.min(s + MAX_WINDOW, digits.length);
			e++
		)
			if (isCardShaped(digits.slice(s, e))) return true;
	return false;
}

/**
 * rc-a's second join leaves out every item of the run that holds 1 or 2 of its digits, the first
 * included (RD-118: a short item that started the run is not beside a card the others hid); none
 * when every item is short.
 */
function shortItemsOf(run: Run): void {
	const digits = new Map<number, number>();
	for (const group of run.groups)
		digits.set(
			group.item,
			(digits.get(group.item) ?? 0) + group.token.digits.length,
		);
	for (const [item, count] of digits)
		if (count <= SHORT_DIGITS) run.short.add(item);
	if (run.short.size === digits.size) run.short.clear();
}

const isN = (digit: string | undefined): boolean =>
	digit !== undefined && digit >= "2" && digit <= "9";

/** Complete phones (section 2) in one separator-run, left to right. */
function phonesOf(run: Run, seg: Seg, texts: readonly string[]): Phone[] {
	const phones: Phone[] = [];
	const groups = run.groups;
	const text = texts[seg.item] ?? "";
	const digitsAt = (index: number): string =>
		index <= seg.last ? (groups[index]?.token.digits ?? "") : "";
	const core = (index: number): number => {
		const a = digitsAt(index);
		const b = digitsAt(index + 1);
		const c = digitsAt(index + 2);
		if (
			a.length === 3 &&
			b.length === 3 &&
			c.length === 4 &&
			isN(a[0]) &&
			isN(b[0])
		)
			return 3;
		if (a.length === 10 && isN(a[0]) && isN(a[3])) return 1;
		return 0;
	};
	const add = (
		from: number,
		count: number,
		lead: number[],
		at?: readonly number[],
	): void => {
		const indices: number[] = [];
		for (let index = from; index < from + count; index++) indices.push(index);
		const firstGroup = groups[from];
		const lastGroup = groups[from + count - 1];
		if (firstGroup === undefined || lastGroup === undefined) return;
		const a = firstGroup.at;
		const b = lastGroup.at + lastGroup.token.digits.length - 1;
		phones.push({
			a,
			b,
			after: lead.map((offset) => a + offset),
			starts: new Set(
				at === undefined
					? indices.map((index) => groups[index]?.at ?? a)
					: at.map((offset) => a + offset),
			),
			groups: indices,
		});
	};
	// Finding 3: the whole separator-run, exactly 10 digits (or 1 then 10) of NANP shape with a
	// group of one digit (digit words, or digits said one by one), is a complete phone; its group
	// starts are at its 1st, 4th and 7th digits after the lead.
	const all = groups
		.slice(seg.first, seg.last + 1)
		.map((group) => group.token.digits);
	const joined = all.join("");
	if (all.some((digits) => digits.length === 1)) {
		const count = seg.last - seg.first + 1;
		if (joined.length === 10 && isN(joined[0]) && isN(joined[3])) {
			add(seg.first, count, [], [0, 3, 6]);
			return phones;
		}
		if (
			joined.length === 11 &&
			joined[0] === "1" &&
			isN(joined[1]) &&
			isN(joined[4])
		) {
			add(seg.first, count, [1], [0, 1, 4, 7]);
			return phones;
		}
	}
	let index = seg.first;
	while (index <= seg.last) {
		const group = groups[index];
		if (group === undefined) break;
		const digits = group.token.digits;
		const plus = text[group.token.start - 1] === "+";
		const glued = /^\d+$/.test(text.slice(group.token.start, group.token.end));
		if (digits === "1") {
			const rest = core(index + 1);
			if (rest > 0) {
				add(index, rest + 1, [1]);
				index += rest + 1;
				continue;
			}
		}
		if (digits.length === 11 && digits[0] === "1" && glued) {
			add(index, 1, [1]);
			index++;
			continue;
		}
		const own = core(index);
		if (own > 0) {
			add(index, own, []);
			index += own;
			continue;
		}
		// `+cc` glued: where the country code ends is unknown, so windows start inside it only at
		// its first digit or where card-shaped (section 2; FL-179's shares, RD-117).
		if (plus && glued && digits.length >= 8 && digits.length <= 15) {
			add(index, 1, []);
			index++;
			continue;
		}
		index++;
	}
	return phones;
}

interface Window {
	readonly s: number;
	readonly e: number;
	readonly shaped: boolean;
	/** Phones whose edges it crosses, and which edges. */
	readonly edges: readonly { p: number; first: boolean; last: boolean }[];
	/** Phones that hold one of its digits. */
	readonly touch: readonly number[];
}

interface Solved {
	readonly taken: readonly Window[];
	readonly touched: ReadonlySet<number>;
	readonly phones: readonly Phone[];
}

/** Rules A and B over one run. */
function solve(run: Run, texts: readonly string[]): Solved {
	const { groups, digits } = run;
	const phones: Phone[] = [];
	for (const seg of run.segs) phones.push(...phonesOf(run, seg, texts));
	phones.forEach((phone, p) => {
		for (const index of phone.groups) {
			const group = groups[index];
			if (group !== undefined) group.phone = p;
		}
	});
	const phoneAt = new Int32Array(digits.length).fill(-1);
	for (const [p, phone] of phones.entries())
		phoneAt.fill(p, phone.a, phone.b + 1);
	// The first phone that ends at or after each digit (phones are in run order).
	const nextPhone = new Int32Array(digits.length + 1);
	for (let d = 0, p = 0; d <= digits.length; d++) {
		while (p < phones.length && (phones[p]?.b ?? 0) < d) p++;
		nextPhone[d] = p;
	}
	const windows: Window[] = [];
	for (let s = 0; s + MIN_WINDOW <= digits.length; s++) {
		const p = phoneAt[s] ?? -1;
		const phone = phones[p];
		const restricted =
			phone !== undefined && !phone.starts.has(s) && !phone.after.includes(s);
		for (
			let e = s + MIN_WINDOW;
			e <= Math.min(s + MAX_WINDOW, digits.length);
			e++
		) {
			const window = digits.slice(s, e);
			if (!passesLuhn(window)) continue;
			const shaped = isCardShaped(window);
			if (restricted && !shaped) continue;
			const edges: { p: number; first: boolean; last: boolean }[] = [];
			const touch: number[] = [];
			for (let q = nextPhone[s] ?? phones.length; q < phones.length; q++) {
				const other = phones[q];
				if (other === undefined || other.a >= e) break;
				touch.push(q);
				const first = s < other.a && e > other.a;
				const last = s <= other.b && e > other.b + 1;
				if (first || last) edges.push({ p: q, first, last });
			}
			windows.push({ s, e, shaped, edges, touch });
		}
	}
	const taken: Window[] = [];
	const touched = new Set<number>();
	const byStart = new Map<number, Window[]>();
	const take = (window: Window): void => {
		taken.push(window);
		const list = byStart.get(window.s);
		if (list === undefined) byStart.set(window.s, [window]);
		else list.push(window);
		for (const p of window.touch) touched.add(p);
	};
	// B1: a window that crosses no phone's edge is taken.
	for (const window of windows) if (window.edges.length === 0) take(window);
	const shapedFrom = new Map<number, boolean>();
	const shapedAt = (start: number): boolean => {
		const known = shapedFrom.get(start);
		if (known !== undefined) return known;
		let found = false;
		for (
			let e = start + MIN_WINDOW;
			e <= Math.min(start + MAX_WINDOW, digits.length);
			e++
		)
			if (isCardShaped(digits.slice(start, e))) found = true;
		shapedFrom.set(start, found);
		return found;
	};
	const context = { run, phones, touched };
	const crosses = (window: Window, phone: Phone): boolean =>
		(window.s < phone.a && window.e > phone.a) ||
		(window.s <= phone.b && window.e > phone.b + 1);
	/** B4: every digit of `window` outside `phone` is covered by windows that cross none of its edges. */
	const covered = (
		window: Window,
		phone: Phone,
		exemptFrom = Number.POSITIVE_INFINITY,
	): boolean => {
		const cover = new Uint8Array(window.e - window.s);
		for (let s = window.s - COVER_LOOK; s <= window.e + COVER_LOOK; s++)
			for (const other of byStart.get(s) ?? []) {
				if (crosses(other, phone)) continue;
				const got = maskedGroups(other, context, true, undefined, {
					start: window.s,
					end: window.e,
				});
				const indices = [...got.more];
				for (let index = got.lo; index <= got.hi; index++) indices.push(index);
				for (const index of indices) {
					const group = groups[index];
					if (group === undefined) continue;
					const from = Math.max(group.at, window.s);
					const to = Math.min(group.at + group.token.digits.length, window.e);
					for (let d = from; d < to; d++) cover[d - window.s] = 1;
				}
			}
		for (let d = window.s; d < window.e; d++)
			if (
				(d < phone.a || d > phone.b) &&
				d < exemptFrom &&
				cover[d - window.s] !== 1
			)
				return false;
		return true;
	};
	const dropped = (window: Window): boolean => {
		for (const { p, last } of window.edges) {
			const phone = phones[p];
			if (phone === undefined) continue;
			// B6 (finding 2): card-shaped from a group's first digit outside every phone, to this
			// phone's last digit (the end-side mirror of B2).
			if (
				window.shaped &&
				window.s < phone.a &&
				window.e === phone.b + 1 &&
				(phoneAt[window.s] ?? -1) === -1 &&
				groups[groupIndexAt(run, window.s)]?.at === window.s
			)
				continue;
			// B2: card-shaped from the phone's first digit, or right after its lead.
			if (
				window.shaped &&
				(window.s === phone.a || phone.after.includes(window.s))
			)
				continue;
			// B3: card-shaped from inside the phone, over its last digit.
			if (window.shaped && window.s > phone.a && window.s <= phone.b && last) {
				if (shapedAt(phone.b + 1)) return true;
				continue;
			}
			if (covered(window, phone)) return true;
			// B4 addition (b1-6, RD-114): a yes or no key after a phone keyed after a card.
			const key = lastShortItem();
			if (
				key !== undefined &&
				window.s < phone.a &&
				window.e - 1 >= key.from &&
				key.item > (groups[phone.groups[0] ?? -1]?.item ?? key.item) &&
				covered(window, phone, key.from)
			)
				return true;
		}
		return false;
	};
	/** The run's last item, when it holds 1 or 2 digits: where its digits start. */
	let lastShort: { item: number; from: number } | null | undefined;
	function lastShortItem(): { item: number; from: number } | undefined {
		if (lastShort === undefined) {
			lastShort = null;
			const last = groups.at(-1);
			if (last !== undefined) {
				let from = last.at;
				let count = 0;
				for (let index = groups.length - 1; index >= 0; index--) {
					const group = groups[index];
					if (group === undefined || group.item !== last.item) break;
					from = group.at;
					count += group.token.digits.length;
				}
				if (count <= SHORT_DIGITS) lastShort = { item: last.item, from };
			}
		}
		return lastShort ?? undefined;
	}
	// B5: the fewest edges first, then leftmost, then longest. A drop never changes what is
	// taken, so checking each candidate when its turn comes applies every drop first.
	const rest = windows
		.filter((window) => window.edges.length > 0)
		.sort((x, y) => x.edges.length - y.edges.length || x.s - y.s || y.e - x.e);
	for (const window of rest) if (!dropped(window)) take(window);
	return { taken, touched, phones };
}

interface Context {
	readonly run: Run;
	readonly phones: readonly Phone[];
	readonly touched: ReadonlySet<number>;
}

/** The groups a taken window masks: lo..hi (its own and, by rule 4, its separator-runs), and more. */
interface Masked {
	readonly lo: number;
	readonly hi: number;
	readonly more: readonly number[];
}

/** Where each group's separator-run reaches without passing an untouched phone. */
interface Reach {
	readonly lo: Int32Array;
	readonly hi: Int32Array;
}

/** Each digit's group, built once per run and length (E8: long runs ask for it per window). */
const groupTables = new WeakMap<Run, Int32Array>();

function groupIndexAt(run: Run, digit: number): number {
	const { groups, digits } = run;
	let table = groupTables.get(run);
	if (table === undefined || table.length !== digits.length) {
		table = new Int32Array(digits.length);
		for (const [index, group] of groups.entries())
			table.fill(index, group.at, group.at + group.token.digits.length);
		groupTables.set(run, table);
	}
	if (digit < 0) return 0;
	if (digit >= table.length) return Math.max(0, groups.length - 1);
	return table[digit] ?? 0;
}

function blockedBy(run: Run, touched: ReadonlySet<number>) {
	return (index: number): boolean => {
		const phone = run.groups[index]?.phone ?? -1;
		return phone >= 0 && !touched.has(phone);
	};
}

function reachOf(run: Run, touched: ReadonlySet<number>): Reach {
	const blocked = blockedBy(run, touched);
	const lo = new Int32Array(run.groups.length);
	const hi = new Int32Array(run.groups.length);
	for (const seg of run.segs) {
		let from = seg.first;
		for (let index = seg.first; index <= seg.last; index++) {
			lo[index] = from;
			if (blocked(index)) from = index + 1;
		}
		let to = seg.last;
		for (let index = seg.last; index >= seg.first; index--) {
			hi[index] = to;
			if (blocked(index)) to = index - 1;
		}
	}
	return { lo, hi };
}

/**
 * The groups a taken window masks: its own, and with `continuation` (C) the rest of its
 * separator-runs (rule 4) and, through item joins, forward to digit s + 19 and back to digit
 * e − 19 (rule 3); never over an untouched phone, never across a word join. `reach` is the
 * separator-run reach for the context's touched phones; without it the walk stops at `clamp`.
 */
function maskedGroups(
	window: Window,
	{ run, touched }: Context,
	continuation: boolean,
	reach?: Reach,
	clamp?: Span,
): Masked {
	const { groups, segs } = run;
	const g0 = groupIndexAt(run, window.s);
	const g1 = groupIndexAt(run, window.e - 1);
	if (!continuation) return { lo: g0, hi: g1, more: [] };
	const blocked = blockedBy(run, touched);
	const first = groups[g0];
	const last = groups[g1];
	const firstSeg = segs[first?.seg ?? -1];
	const lastSeg = segs[last?.seg ?? -1];
	if (first === undefined || last === undefined || !firstSeg || !lastSeg)
		return { lo: g0, hi: g1, more: [] };
	// E7, E8: with a clamp, nothing past it is walked (what lies there covers nothing in it).
	const clampLo =
		clamp === undefined ? undefined : groupIndexAt(run, clamp.start);
	const clampHi =
		clamp === undefined ? undefined : groupIndexAt(run, clamp.end - 1);
	let lo: number;
	let hi: number;
	if (reach !== undefined) {
		lo = Math.min(g0, reach.lo[g0] ?? g0);
		hi = Math.max(g1, reach.hi[g1] ?? g1);
	} else {
		lo = g0;
		while (
			lo - 1 >= firstSeg.first &&
			!blocked(lo - 1) &&
			(clampLo === undefined || lo > clampLo)
		)
			lo--;
		hi = g1;
		while (
			hi + 1 <= lastSeg.last &&
			!blocked(hi + 1) &&
			(clampHi === undefined || hi < clampHi)
		)
			hi++;
	}
	const more: number[] = [];
	const fromEnd =
		reach !== undefined
			? hi >= lastSeg.last
			: (clampHi === undefined || lastSeg.last <= clampHi) &&
				!blockedBetween(g1, lastSeg.last, blocked);
	if (fromEnd) {
		let seg = last.seg + 1;
		forward: while (segs[seg]?.link === "item") {
			const next = segs[seg];
			if (next === undefined) break;
			for (let index = next.first; index <= next.last; index++) {
				const group = groups[index];
				if (
					group === undefined ||
					group.at >= window.s + REACH ||
					blocked(index)
				)
					break forward;
				more.push(index);
			}
			seg++;
		}
	}
	const fromStart =
		reach !== undefined
			? lo <= firstSeg.first
			: (clampLo === undefined || firstSeg.first >= clampLo) &&
				!blockedBetween(firstSeg.first, g0, blocked);
	if (fromStart) {
		let seg = first.seg;
		backward: while (segs[seg]?.link === "item") {
			const previous = segs[seg - 1];
			if (previous === undefined) break;
			for (let index = previous.last; index >= previous.first; index--) {
				const group = groups[index];
				if (
					group === undefined ||
					group.at + group.token.digits.length - 1 < window.e - REACH ||
					blocked(index)
				)
					break backward;
				more.push(index);
			}
			seg--;
		}
	}
	return { lo, hi, more };
}

function blockedBetween(
	from: number,
	to: number,
	blocked: (index: number) => boolean,
): boolean {
	for (let index = from; index <= to; index++) if (blocked(index)) return true;
	return false;
}

/** The run with the short joined items left out (rc-a). */
function withoutShort(run: Run): Run {
	const reduced = newRun();
	for (const seg of run.segs) {
		if (run.short.has(seg.item)) continue;
		const tokens: Token[] = [];
		for (let index = seg.first; index <= seg.last; index++) {
			const group = run.groups[index];
			if (group !== undefined) tokens.push(group.token);
		}
		const link: Link =
			reduced.segs.length === 0
				? "start"
				: seg.link === "start"
					? "item"
					: seg.link;
		addSeg(reduced, seg.item, tokens, link);
	}
	return reduced;
}

/** Screen items with the one rule set; see the file comment. */
/** Main's card starts: a run's first digit, or a group of four or more, past any zeros. */
function mayBeginCard(run: Run, at: number): boolean {
	// The zeros are skipped forward, so a start is never a zero (E8: look back from `at` only).
	if (run.digits[at] === undefined || run.digits[at] === "0") return false;
	for (let index = groupIndexAt(run, at); index >= 0; index--) {
		const group = run.groups[index];
		if (group === undefined) return false;
		for (let d = group.at; d < at; d++) if (run.digits[d] !== "0") return false;
		const first = run.segs[group.seg]?.first === index;
		if (first || group.token.digits.length >= 4) return true;
	}
	return false;
}

/** Groups g0..g1 hold a word join (ordinary words between digits of one item). */
function crossesWord(run: Run, g0: number, g1: number): boolean {
	for (let index = g0 + 1; index <= g1; index++) {
		const group = run.groups[index];
		const seg = group === undefined ? undefined : run.segs[group.seg];
		if (seg !== undefined && seg.first === index && seg.link === "word")
			return true;
	}
	return false;
}

export function screenItems(
	items: readonly ItemIn[],
	options: ScreenOptions = {},
): Screen {
	const texts = items.map((item) => item.text);
	const { runs, liveFrom } = runsOf(items, options);
	const masked = items.map(() => new Map<number, Token>());
	const windowed = items.map(() => false);
	const phoneMasked = items.map(() => false);
	const phoneStarts = items.map(() => new Set<number>());
	const cards: CardFound[] = [];
	const lastIndex = items.length - 1;
	let cardBefore = false;
	const about =
		options.card_live === true || items.some((item) => hasCardWord(item.text));
	const itemDigits = items.map(() => "");
	for (const item of items.keys())
		itemDigits[item] = tokensOf(items[item]?.text ?? "", true)
			.map((token) => token.digits)
			.join("");
	const mark = (run: Run, index: number): void => {
		const group = run.groups[index];
		if (group === undefined) return;
		masked[group.item]?.set(group.token.start, group.token);
	};
	const apply = (run: Run, solved: Solved, continuation: boolean): void => {
		const context = { run, phones: solved.phones, touched: solved.touched };
		const reach = reachOf(run, solved.touched);
		// Group intervals from every window, summed once (a long run takes many windows).
		const starts = new Int32Array(run.groups.length + 1);
		for (const window of solved.taken) {
			const got = maskedGroups(window, context, continuation, reach);
			starts[got.lo] = (starts[got.lo] ?? 0) + 1;
			starts[got.hi + 1] = (starts[got.hi + 1] ?? 0) - 1;
			for (const index of got.more) mark(run, index);
			const holders = new Set<number>();
			const g0 = groupIndexAt(run, window.s);
			const g1 = groupIndexAt(run, window.e - 1);
			for (let index = g0; index <= g1; index++) {
				const group = run.groups[index];
				if (group !== undefined) holders.add(group.item);
			}
			for (const item of holders) windowed[item] = true;
			const end = run.groups[g1];
			if (
				window.shaped &&
				end !== undefined &&
				end.item < lastIndex &&
				window.e === end.at + end.token.digits.length &&
				run.groups[g1 + 1]?.item !== end.item
			)
				cardBefore = true;
			if (window.shaped) {
				const digits = run.digits.slice(window.s, window.e);
				const list = [...holders].sort((x, y) => x - y);
				const whole =
					list.map((item) => itemDigits[item] ?? "").join("") === digits;
				const named =
					mayBeginCard(run, window.s) && (about || !crossesWord(run, g0, g1));
				cards.push({ digits, items: list, whole, named });
			}
		}
		let depth = 0;
		for (let index = 0; index < run.groups.length; index++) {
			depth += starts[index] ?? 0;
			if (depth > 0) mark(run, index);
		}
		for (const p of solved.touched) {
			const phone = solved.phones[p];
			if (phone === undefined) continue;
			for (const index of phone.groups) {
				mark(run, index);
				const group = run.groups[index];
				if (group === undefined) continue;
				phoneMasked[group.item] = true;
				if (index === phone.groups[0])
					phoneStarts[group.item]?.add(group.token.start);
			}
		}
	};
	for (const run of runs) {
		if (run.digits.length >= MIN_WINDOW) apply(run, solve(run, texts), true);
		for (const [index, group] of run.groups.entries())
			if (group.token.digits.length >= GLUED_WHOLE) mark(run, index);
		if (options.second_join !== false && run.short.size > 0) {
			const reduced = withoutShort(run);
			if (reduced.digits.length >= MIN_WINDOW)
				apply(reduced, solve(reduced, texts), false);
		}
	}
	return {
		items: items.map((item, index) => {
			const tokens = [...(masked[index]?.values() ?? [])].sort(
				(x, y) => x.start - y.start,
			);
			const spans = tokens.map((token) => {
				const before = item.text[token.start - 1];
				const opens =
					before === "+" ||
					(before === "(" && phoneStarts[index]?.has(token.start) === true);
				return { start: opens ? token.start - 1 : token.start, end: token.end };
			});
			return {
				spans,
				windowed: windowed[index] === true,
				phone_masked: phoneMasked[index] === true,
				digits: itemDigits[index] ?? "",
			};
		}),
		cards,
		live_from: liveFrom,
		last: {
			card_before: cardBefore,
			completes_card: runs.some((run) => completesCard(run, lastIndex)),
		},
	};
}

/**
 * Rule K (b) fails: a card-shaped window that ends at the item's last digit in this run starts
 * where a card may begin (an item's first digit, or a group of four or more: the named start).
 */
function completesCard(run: Run, item: number): boolean {
	let last = -1;
	for (const group of run.groups)
		if (group.item === item) last = group.at + group.token.digits.length - 1;
	if (last < 0) return false;
	for (
		let length = MIN_WINDOW;
		length <= MAX_WINDOW && last + 1 - length >= 0;
		length++
	) {
		const start = last + 1 - length;
		const digits = run.digits.slice(start, last + 1);
		if (passesLuhn(digits) && isCardShaped(digits) && mayBeginCard(run, start))
			return true;
	}
	return false;
}

/** Spans joined only by separators are one mark. */
export function renderMasked(text: string, spans: readonly Span[]): string {
	const sorted = [...spans].sort((x, y) => x.start - y.start);
	const merged: { start: number; end: number }[] = [];
	for (const span of sorted) {
		const last = merged.at(-1);
		if (
			last !== undefined &&
			(span.start <= last.end || separates(text.slice(last.end, span.start)))
		)
			last.end = Math.max(last.end, span.end);
		else merged.push({ start: span.start, end: span.end });
	}
	let out = "";
	let cursor = 0;
	for (const span of merged) {
		out += text.slice(cursor, span.start) + CARD_MARK;
		cursor = span.end;
	}
	return out + text.slice(cursor);
}

/** The digit groups of one text in separator-runs, each group with whether it is in a complete phone. */
export function separatorRunsOf(
	text: string,
): { start: number; end: number; digits: string; phone: boolean }[][] {
	const tokens = tokensOf(text, false);
	return separatorRuns(text, tokens).map((tokens) => {
		const run = newRun();
		addSeg(run, 0, tokens, "start");
		const seg = run.segs[0];
		const phones = seg === undefined ? [] : phonesOf(run, seg, [text]);
		const inPhone = new Set(phones.flatMap((phone) => phone.groups));
		return run.groups.map((group, index) => ({
			start: group.token.start,
			end: group.token.end,
			digits: group.token.digits,
			phone: inPhone.has(index),
		}));
	});
}

/** The prefix before an item's first digit lets it join a run (edge filler, or lead-in with card words). */
export function joinsBefore(prefix: string, cardLive: boolean): boolean {
	return (
		(prefix.length <= GAP_CHARS && EDGE_FILLER.test(prefix)) ||
		(cardLive && prefix.length <= LEAD_IN_CHARS && LEAD_IN.test(prefix))
	);
}

/** Text after an item's last digit (or mark) that a joining item may follow. */
export function isEdgeFiller(text: string): boolean {
	return text.length <= GAP_CHARS && EDGE_FILLER.test(text);
}
