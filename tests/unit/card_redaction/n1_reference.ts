// Sweep C, N1: the card redaction as it was BEFORE the fix (src/domain/safety/redact_card_numbers.ts
// in the tree at fba2d3c), kept here only as the reference the equivalence proofs compare against
// (n1_redaction_equivalence.test.ts). Copied unchanged apart from the two renamed functions
// (`referenceFindCardSpans`, `referenceRedactCardNumbers`), the dropped `export` of the rest and
// the formatter's line breaks.
// Its recursive `referenceFindCardSpans` is the step that took time with the square of a run's
// length. Never import this from `src/`; never "fix" it: it must stay the old behaviour.
//
// RD-2 (rows RD-45, RD-66; D-132, D-133; section 7 "The reference becomes RD-2's rules"): the
// whole-text reference is now `referenceRd2RedactCardNumbers`, at the end of this file. The old
// functions stay unchanged: the span-finder proofs still compare against them.
// Revision 8 (fresh review rulings, 3b50c41): the RD-2 part follows the ruled rules: item join
// case 4 (finding 1), B6 (finding 2) and the finding-3 complete phone. RD-118's short items were
// already as ref4/ref5 here (every item of the run holding 1 or 2 of its digits, the first
// included; none when all are short).
import { isCardShaped } from "../../../src/domain/safety/card_brands.js";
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

// ---------------------------------------------------------------------------------------------
// RD-2 revision 8 (docs/design/2026-11-30-redaction-v2-rules.md, sections 2 and 3). A port of the
// rule table's own reference model (the spec session's ref4.mts), written from the spec and not
// from src/. The only things it takes from outside this file are the card-shape test
// (isCardShaped) and the unchanged security-code rule above (rule H). The note rules (G) are not
// here. Never import src's redaction into it.

/** An element that must exist; the model never reads past an end on purpose. */
function must<T>(value: T | undefined): T {
	if (value === undefined) throw new Error("rd2 reference: missing element");
	return value;
}

const RD2_INVISIBLE =
	/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const RD2_NON_ASCII_DIGIT = /(?![0-9])\p{Nd}/gu;
const RD2_ANY_DIGIT = /\p{Nd}/u;
const RD2_SPACES = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g;
const RD2_DASHES = /[\u2010-\u2015\u2212\u2e3a\u2e3b\ufe58\ufe63\uff0d]/g;
const RD2_CJK_NUMERALS =
	/[\u3007\u96f6\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d]/g;
const RD2_CJK: Readonly<Record<string, string>> = {
	"\u3007": "0",
	"\u96f6": "0",
	"\u4e00": "1",
	"\u4e8c": "2",
	"\u4e09": "3",
	"\u56db": "4",
	"\u4e94": "5",
	"\u516d": "6",
	"\u4e03": "7",
	"\u516b": "8",
	"\u4e5d": "9",
};

function rd2AsciiDigit(ch: string): string {
	const code = ch.codePointAt(0) ?? 0;
	let zero = code;
	while (zero > 0 && RD2_ANY_DIGIT.test(String.fromCodePoint(zero - 1))) zero--;
	return String((code - zero) % 10);
}

function rd2Normalise(t: string): string {
	return t
		.replace(RD2_INVISIBLE, "")
		.normalize("NFKC")
		.replace(RD2_NON_ASCII_DIGIT, rd2AsciiDigit)
		.replace(RD2_SPACES, " ")
		.replace(RD2_DASHES, "-")
		.replace(RD2_CJK_NUMERALS, (c) => must(RD2_CJK[c]));
}

const RD2_TOKEN = new RegExp(
	String.raw`\b(?:double|triple)\s+(?:${DIGIT_WORD})\b|(?:${DIGIT_WORD})+\d+|\d+(?:${DIGIT_WORD})+|\b(?:${DIGIT_WORD})\b|\d+`,
	"gi",
);
const RD2_SEPWORDS =
	"dash|hyphen|slash|dot|point|and|then|space|comma|uh|um|er|ah|hmm|ext|extension|x";
const RD2_SEPCH = String.raw`\s.,\-/_\u00b7:;()`;
const RD2_GAP = new RegExp(
	String.raw`^(?:[${RD2_SEPCH}]|\b(?:${RD2_SEPWORDS})\b)*$`,
	"i",
);
const RD2_EDGEWORDS =
	"so|okay|ok|yes|yeah|it's|its|it is|is|the rest is|rest is|and the rest is|next";
const RD2_EDGE = new RegExp(
	String.raw`^(?:[${RD2_SEPCH}!?*#]|\b(?:${RD2_SEPWORDS}|${RD2_EDGEWORDS})\b)*$`,
	"i",
);
const RD2_LEADIN = new RegExp(
	String.raw`^(?:[${RD2_SEPCH}!?*#]|\b(?:${RD2_SEPWORDS}|${RD2_EDGEWORDS}|right|now|are|that's|the|rest|of it|last|second|third|final|part|bit|digits?|numbers|please|thanks|thank you)\b)*$`,
	"i",
);
const RD2_CARDWORDS = /\b(?:card|visa|mastercard|amex|credit|debit)\b/i;
const RD2_DIGIT_WORD_ONLY = new RegExp(`^(?:${DIGIT_WORD})$`, "i");
const RD2_LEAD_COUNT = /\b(?:two|three|four|five|six|eight)\b/gi;

function rd2TokenDigits(raw: string): string {
	const t = raw.toLowerCase().replace(/\s+/g, " ");
	const times = t.startsWith("triple ") ? 3 : t.startsWith("double ") ? 2 : 1;
	const word = t.replace(/^(?:double|triple) /, "");
	if (/^\d+$/.test(word)) return word;
	return word
		.replace(new RegExp(DIGIT_WORD, "g"), (m) => must(DIGIT_WORDS[m]))
		.replace(/^(\d)$/, (d) => d.repeat(times));
}

export type Rd2Item = { text: string; kind: "speech" | "keypad" };
type Rd2Token = {
	item: number;
	start: number;
	end: number;
	digits: string;
	plus: boolean;
};
type Rd2Group = Rd2Token & { srun: number; wrun: number };
type Rd2Phone = {
	first: number;
	last: number;
	lead: number;
	starts: number[];
};
type Rd2Window = [number, number];

const rd2Nxx = (c: string | undefined) =>
	c !== undefined && c >= "2" && c <= "9";

function rd2Phones(gs: Rd2Group[], off: number[]): Rd2Phone[] {
	const out: Rd2Phone[] = [];
	let i = 0;
	while (i < gs.length) {
		// Finding 3 (revision 8): the digits of one separator-run in one item, exactly 10 (or `1`
		// then 10), with a group of one digit, of NANP shape, are a complete phone. Its group
		// starts are at its 1st, 4th and 7th digits after the lead (RD-126 to RD-128).
		const head = must(gs[i]);
		const before = gs[i - 1];
		if (
			before === undefined ||
			before.srun !== head.srun ||
			before.item !== head.item
		) {
			let j = i;
			while (gs[j + 1]?.srun === head.srun && gs[j + 1]?.item === head.item)
				j++;
			const seg = gs.slice(i, j + 1);
			const all = seg.map((x) => x.digits).join("");
			const first = must(off[i]);
			if (seg.some((x) => x.digits.length === 1)) {
				if (all.length === 10 && rd2Nxx(all[0]) && rd2Nxx(all[3])) {
					out.push({
						first,
						last: first + 10,
						lead: first,
						starts: [first, first + 3, first + 6],
					});
					i = j + 1;
					continue;
				}
				if (
					all.length === 11 &&
					all[0] === "1" &&
					rd2Nxx(all[1]) &&
					rd2Nxx(all[4])
				) {
					out.push({
						first,
						last: first + 11,
						lead: first + 1,
						starts: [first, first + 1, first + 4, first + 7],
					});
					i = j + 1;
					continue;
				}
			}
		}
		const g = (k: number) =>
			gs[i + k]?.srun === gs[i]?.srun ? gs[i + k] : undefined;
		const len = (k: number) => g(k)?.digits.length ?? -1;
		const nxx = (k: number, at: number) => rd2Nxx(g(k)?.digits[at]);
		const nanp334 = (k: number) =>
			len(k) === 3 &&
			len(k + 1) === 3 &&
			len(k + 2) === 4 &&
			nxx(k, 0) &&
			nxx(k + 1, 0);
		const nanp10 = (k: number) => len(k) === 10 && nxx(k, 0) && nxx(k, 3);
		const lead1 = len(0) === 1 && g(0)?.digits === "1";
		const o = (k: number) => must(off[i + k]);
		let phone: Rd2Phone | undefined;
		let used = 0;
		if (lead1 && nanp334(1)) {
			phone = {
				first: o(0),
				last: o(3) + 4,
				lead: o(1),
				starts: [o(0), o(1), o(2), o(3)],
			};
			used = 4;
		} else if (lead1 && nanp10(1)) {
			phone = {
				first: o(0),
				last: o(1) + 10,
				lead: o(1),
				starts: [o(0), o(1)],
			};
			used = 2;
		} else if (
			len(0) === 11 &&
			g(0)?.digits[0] === "1" &&
			nxx(0, 1) &&
			nxx(0, 4)
		) {
			phone = {
				first: o(0),
				last: o(0) + 11,
				lead: o(0) + 1,
				starts: [o(0), o(0) + 1],
			};
			used = 1;
		} else if (nanp334(0)) {
			phone = {
				first: o(0),
				last: o(2) + 4,
				lead: o(0),
				starts: [o(0), o(1), o(2)],
			};
			used = 3;
		} else if (nanp10(0)) {
			phone = { first: o(0), last: o(0) + 10, lead: o(0), starts: [o(0)] };
			used = 1;
		} else if (g(0)?.plus && len(0) >= 8 && len(0) <= 15) {
			phone = { first: o(0), last: o(0) + len(0), lead: o(0), starts: [o(0)] };
			used = 1;
		}
		if (phone) {
			out.push(phone);
			i += used;
		} else i++;
	}
	return out;
}

/**
 * The digit tokens of every item, count words left out. Revision 5 (b1-7, qa E1 to E6): main's
 * `isCount` only. While card words are live, a bare digit word is a count when it comes right
 * after last, next, first, other or final (whitespace between) and its own separator-run holds
 * just that one digit. Revision 3's lead-in count rule (b) is deleted.
 */
function rd2Tokens(
	norm: readonly string[],
	liveCard: (item: number) => boolean,
): Rd2Token[] {
	const toks: Rd2Token[] = [];
	norm.forEach((t, item) => {
		for (const m of t.matchAll(RD2_TOKEN)) {
			const digits = rd2TokenDigits(m[0]);
			if (digits)
				toks.push({
					item,
					start: m.index,
					end: m.index + m[0].length,
					digits,
					plus: t[m.index - 1] === "+",
				});
		}
	});
	const said = (k: number) => {
		const tk = must(toks[k]);
		return must(norm[tk.item]).slice(tk.start, tk.end);
	};
	const drop = new Set<number>();
	toks.forEach((tk, k) => {
		if (!liveCard(tk.item) || !RD2_DIGIT_WORD_ONLY.test(said(k))) return;
		const text = must(norm[tk.item]);
		if (!/\b(?:last|next|first|other|final)\s+$/i.test(text.slice(0, tk.start)))
			return;
		const next = toks[k + 1];
		const gap = next?.item === tk.item ? text.slice(tk.end, next.start) : "";
		const joinsNext =
			next?.item === tk.item && gap.length <= 24 && RD2_GAP.test(gap);
		if (!joinsNext) drop.add(k);
	});
	return toks.filter((_, k) => !drop.has(k));
}

/** Separator-runs (with main's aside, S-1) and word-joined runs. */
function rd2Groups(
	items: readonly Rd2Item[],
	norm: readonly string[],
): Rd2Group[] {
	const liveCard = (item: number) =>
		items.slice(0, item + 1).some((it) => RD2_CARDWORDS.test(it.text));
	const toks = rd2Tokens(norm, liveCard);
	const itemDigits = new Map<number, number>();
	for (const tk of toks)
		itemDigits.set(tk.item, (itemDigits.get(tk.item) ?? 0) + tk.digits.length);
	const sOf: number[] = [];
	const aside: boolean[] = [];
	let s = -1;
	let asideId = 100_000;
	let asideItem = -1;
	let prev: Rd2Token | undefined;
	let prevAt = -1;
	const srunDigits = (run: number, upTo: number) => {
		let digits = "";
		for (let k = 0; k < upTo; k++)
			if (sOf[k] === run && !aside[k]) digits += must(toks[k]).digits;
		return digits;
	};
	/** The digits of the run `at` ends: its separator-run, with the word joins before it. */
	const runBefore = (at: number): string => {
		let run = must(sOf[at]);
		let digits = srunDigits(run, at + 1);
		for (;;) {
			const firstOf = sOf.findIndex((x, k) => x === run && !aside[k]);
			let back = firstOf - 1;
			while (back >= 0 && aside[back]) back--;
			if (back < 0) return digits;
			const earlier = must(sOf[back]);
			const earlierDigits = srunDigits(earlier, back + 1);
			const wordJoin =
				must(toks[back]).item === must(toks[firstOf]).item &&
				earlierDigits.length >= 4 &&
				digits.length >= 4;
			if (!wordJoin) return digits;
			digits = earlierDigits + digits;
			run = earlier;
		}
	};
	const holdsCardShaped = (digits: string) => {
		for (let a = 0; a + 13 <= digits.length; a++)
			for (let b = a + 13; b <= Math.min(a + 19, digits.length); b++)
				if (isCardShaped(digits.slice(a, b))) return true;
		return false;
	};
	for (const [at, tk] of toks.entries()) {
		if (asideItem === tk.item) {
			sOf.push(asideId);
			aside.push(true);
			continue;
		}
		let joins = false;
		if (prev && prev.item === tk.item) {
			const gap = must(norm[tk.item]).slice(prev.end, tk.start);
			joins = gap.length <= 24 && RD2_GAP.test(gap);
		} else if (prev) {
			const raw = must(norm[tk.item]).slice(0, tk.start);
			const about = liveCard(tk.item);
			const prefix = about ? raw.replace(RD2_LEAD_COUNT, "") : raw;
			const item = must(items[tk.item]);
			joins =
				item.kind === "keypad" ||
				(prefix.length <= 24 && RD2_EDGE.test(prefix)) ||
				(about && prefix.length <= 40 && RD2_LEADIN.test(prefix)) ||
				// Item join case 4 (finding 1, revision 8): 1 or 2 digits and a card word, card words
				// live before it, and the run before it holds no card-shaped window yet (RD-122, RD-123).
				((itemDigits.get(tk.item) ?? 0) <= 2 &&
					RD2_CARDWORDS.test(item.text) &&
					items.slice(0, tk.item).some((it) => RD2_CARDWORDS.test(it.text)) &&
					!holdsCardShaped(runBefore(prevAt)));
			if (
				!joins &&
				(itemDigits.get(tk.item) ?? 0) <= 2 &&
				!RD2_CARDWORDS.test(item.text)
			) {
				asideItem = tk.item;
				asideId++;
				sOf.push(asideId);
				aside.push(true);
				continue;
			}
		}
		asideItem = -1;
		if (!joins) s++;
		sOf.push(s);
		aside.push(false);
		prev = tk;
		prevAt = at;
	}
	const sDigits = new Map<number, number>();
	toks.forEach((tk, k) => {
		const run = must(sOf[k]);
		sDigits.set(run, (sDigits.get(run) ?? 0) + tk.digits.length);
	});
	const wOf: number[] = [];
	let w = -1;
	let lastReal = -1;
	toks.forEach((tk, k) => {
		if (aside[k]) {
			wOf.push(must(sOf[k]));
			return;
		}
		if (lastReal >= 0 && sOf[k] === sOf[lastReal]) {
			wOf.push(must(wOf[lastReal]));
			lastReal = k;
			return;
		}
		const wordJoin =
			lastReal >= 0 &&
			toks[lastReal]?.item === tk.item &&
			(sDigits.get(must(sOf[lastReal])) ?? 0) >= 4 &&
			(sDigits.get(must(sOf[k])) ?? 0) >= 4;
		if (!wordJoin) w++;
		wOf.push(w);
		lastReal = k;
	});
	return toks.map((tk, k) => ({
		...tk,
		srun: must(sOf[k]),
		wrun: must(wOf[k]),
	}));
}

const rd2Crosses = (x: Rd2Window, p: Rd2Phone) =>
	(x[0] < p.first && p.first < x[1]) || (x[0] < p.last && p.last < x[1]);

/** The digit positions of one run that are masked (rules A to D and the second join). */
function rd2MaskedDigits(gs: Rd2Group[]): Set<number> {
	const off: number[] = [];
	let d = "";
	for (const g of gs) {
		off.push(d.length);
		d += g.digits;
	}
	const n = d.length;
	const digitGroup: Rd2Group[] = [];
	for (const g of gs)
		for (let q = 0; q < g.digits.length; q++) digitGroup.push(g);
	const phones = rd2Phones(gs, off);

	const windows: Rd2Window[] = [];
	for (let start = 0; start < n; start++) {
		const inside = phones.find((p) => start > p.first && start < p.last);
		const open =
			!inside || inside.starts.includes(start) || start === inside.lead;
		for (let len = 13; len <= 19 && start + len <= n; len++) {
			const digits = d.slice(start, start + len);
			if (passesLuhn(digits) && (open || isCardShaped(digits)))
				windows.push([start, start + len]);
		}
	}

	// Continuation (rule C): within one item the whole separator-run, across items to 19 digits.
	function extent(
		x: Rd2Window,
		untouched: (p: Rd2Phone) => boolean,
	): Set<number> {
		const m = new Set<number>();
		for (let q = x[0]; q < x[1]; q++) m.add(q);
		for (let q = x[1]; q < n; q++) {
			if (digitGroup[q - 1]?.srun !== digitGroup[q]?.srun) break;
			if (phones.some((p) => p.first === q && untouched(p))) break;
			if (digitGroup[q]?.item !== digitGroup[x[1] - 1]?.item && q >= x[0] + 19)
				break;
			m.add(q);
		}
		for (let q = x[0] - 1; q >= 0; q--) {
			if (digitGroup[q]?.srun !== digitGroup[q + 1]?.srun) break;
			if (phones.some((p) => p.last === q + 1 && untouched(p))) break;
			if (digitGroup[q]?.item !== digitGroup[x[0]]?.item && q < x[1] - 19)
				break;
			m.add(q);
		}
		return m;
	}

	// The phone barrier (rule B).
	const crossedBy = (x: Rd2Window) => phones.filter((p) => rd2Crosses(x, p));
	const taken: Rd2Window[] = [];
	const undecided: { x: Rd2Window; against: Rd2Phone[] }[] = [];
	for (const x of windows) {
		const crossed = crossedBy(x);
		let against = crossed;
		if (crossed.length > 0 && isCardShaped(d.slice(x[0], x[1]))) {
			const startPhone = crossed.find(
				(p) => (x[0] === p.first || x[0] === p.lead) && x[1] > p.last,
			);
			const inside = crossed.find(
				(p) =>
					x[0] > p.first && x[0] < p.last && x[0] !== p.lead && x[1] > p.last,
			);
			if (startPhone) against = crossed.filter((p) => p !== startPhone);
			else if (inside) {
				const cardAfter = windows.some(
					(y) => y[0] === inside.last && isCardShaped(d.slice(y[0], y[1])),
				);
				if (cardAfter) continue;
				against = crossed.filter((p) => p !== inside);
			}
			// B6 (finding 2, revision 8; the end-side mirror of B2): a card-shaped window that starts
			// at a group's first digit outside every phone and ends at a phone's last digit is never
			// dropped against that phone (RD-124, RD-125).
			const atGroupStart = off.includes(x[0]);
			const outsidePhones = phones.every(
				(p) => x[0] < p.first || x[0] >= p.last,
			);
			if (atGroupStart && outsidePhones)
				against = against.filter((p) => !(x[0] < p.first && x[1] === p.last));
		}
		if (against.length === 0) taken.push(x);
		else undecided.push({ x, against });
	}
	const untouchedBy = (set: Rd2Window[]) => (p: Rd2Phone) =>
		!set.some((x) => x[0] < p.last && x[1] > p.first);
	// B4's addition (b1-6, RD-114): a window that starts before the phone and ends in the run's last
	// item, of 1 or 2 digits and later than the phone's, needs no cover for that item's digits.
	const lastItem = must(gs[gs.length - 1]).item;
	const lastItemDigits = gs
		.filter((g) => g.item === lastItem)
		.reduce((sum, g) => sum + g.digits.length, 0);
	const excused = (x: Rd2Window, p: Rd2Phone, z: number) =>
		x[0] < p.first &&
		digitGroup[x[1] - 1]?.item === lastItem &&
		lastItemDigits <= 2 &&
		lastItem > must(digitGroup[p.last - 1]).item &&
		digitGroup[z]?.item === lastItem;
	while (undecided.length > 0) {
		let dropped = false;
		for (let u = undecided.length - 1; u >= 0; u--) {
			const { x, against } = must(undecided[u]);
			const drop = against.some((p) => {
				const cover = new Set<number>();
				for (const y of taken)
					if (!rd2Crosses(y, p))
						for (const q of extent(y, untouchedBy(taken))) cover.add(q);
				for (let z = x[0]; z < x[1]; z++)
					if (
						(z < p.first || z >= p.last) &&
						!cover.has(z) &&
						!excused(x, p, z)
					)
						return false;
				return true;
			});
			if (drop) {
				undecided.splice(u, 1);
				dropped = true;
			}
		}
		if (!dropped && undecided.length > 0) {
			undecided.sort(
				(a, b) =>
					crossedBy(a.x).length - crossedBy(b.x).length ||
					a.x[0] - b.x[0] ||
					b.x[1] - a.x[1],
			);
			taken.push(must(undecided.shift()).x);
		}
	}

	const untouched = untouchedBy(taken);
	const masked = new Set<number>();
	for (const x of taken) for (const q of extent(x, untouched)) masked.add(q);
	for (const p of phones)
		if (!untouched(p)) for (let q = p.first; q < p.last; q++) masked.add(q);

	// The second join (rc-a): windows also tried with the items of 1 or 2 digits left out.
	const perItem = new Map<number, number>();
	for (const g of gs)
		perItem.set(g.item, (perItem.get(g.item) ?? 0) + g.digits.length);
	const short = new Set(
		[...perItem].filter(([, count]) => count <= 2).map(([item]) => item),
	);
	if (short.size === 0 || short.size === perItem.size) return masked;
	const map: number[] = [];
	let rest = "";
	gs.forEach((g, j) => {
		if (short.has(g.item)) return;
		for (let q = 0; q < g.digits.length; q++) {
			map.push(must(off[j]) + q);
			rest += g.digits[q];
		}
	});
	const kept = phones.filter(
		(p) =>
			map.includes(p.first) &&
			map.includes(p.last - 1) &&
			map.indexOf(p.last - 1) - map.indexOf(p.first) === p.last - 1 - p.first,
	);
	for (let start = 0; start < rest.length; start++)
		for (let len = 13; len <= 19 && start + len <= rest.length; len++) {
			const digits = rest.slice(start, start + len);
			if (!passesLuhn(digits)) continue;
			const span = map.slice(start, start + len);
			const from = must(span[0]);
			const to = must(span[span.length - 1]);
			if (to - from === len - 1) continue;
			const crossesPhone = kept.some(
				(p) =>
					(from < p.first && to >= p.first) || (from < p.last && to >= p.last),
			);
			if (crossesPhone && !isCardShaped(digits)) continue;
			for (const q of span) masked.add(q);
			for (const p of phones)
				if (span.some((q) => q >= p.first && q < p.last))
					for (let z = p.first; z < p.last; z++) masked.add(z);
		}
	return masked;
}

/** RD-2's screening of the items of one call, in order: each item's text with its marks. */
export function referenceRd2Screen(items: readonly Rd2Item[]): string[] {
	const norm = items.map((it) => rd2Normalise(it.text));
	const groups = rd2Groups(items, norm);
	const maskedGroups = new Set<Rd2Group>();
	for (const run of new Set(groups.map((g) => g.wrun))) {
		const gs = groups.filter((g) => g.wrun === run);
		const masked = rd2MaskedDigits(gs);
		let offset = 0;
		for (const g of gs) {
			for (let q = offset; q < offset + g.digits.length; q++)
				if (masked.has(q)) maskedGroups.add(g);
			offset += g.digits.length;
		}
	}
	return norm.map((t, item) => {
		let out = "";
		let cursor = 0;
		let open = false;
		for (const g of groups) {
			if (g.item !== item) continue;
			const hit = maskedGroups.has(g);
			let start = g.start;
			if (hit && t[start - 1] === "+") start--;
			if (hit && !open && t[start - 1] === "(") start--;
			const between = t.slice(cursor, start);
			if (hit) {
				if (!(open && RD2_GAP.test(between)))
					out += between + CARD_REDACTION_MARK;
				open = true;
			} else {
				out += between + t.slice(start, g.end);
				open = false;
			}
			cursor = g.end;
		}
		return out + t.slice(cursor);
	});
}

/** One text under RD-2, with the unchanged security-code rule (rule H). One mark counts once. */
export function referenceRd2RedactCardNumbers(input: string): {
	text: string;
	redactions: number;
} {
	const text = must(referenceRd2Screen([{ text: input, kind: "speech" }])[0]);
	const marks = text.split(CARD_REDACTION_MARK).length - 1;
	if (marks === 0) return { text, redactions: 0 };
	const codes = redactSecurityCodes(text);
	return { text: codes.text, redactions: marks + codes.count };
}
