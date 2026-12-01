/**
 * D-137: the one normal form a text is put in before any digit in it is counted (invariant 6,
 * R-15). A card number written with invisible characters between its digits ("4<U+034F>1<U+034F>…")
 * or in non-ASCII digits is read by a person or a model as the card; every check that counts
 * digits must therefore count them in this form. D-150: the form is for detection only; what is
 * stored is the original text with only the found ranges replaced (digitNormalFormMapped, below).
 *
 * Steps, in order:
 *  1. NFC. It only composes (a letter and its accent become one character, so step 2 does not
 *     take the accent off it); no canonical composition holds a digit, so none can hide one.
 *  2. Removed, each one wherever it stands:
 *     - every default-ignorable code point (\p{Default_Ignorable_Code_Point}: the combining
 *       grapheme joiner U+034F, zero-width and bidirectional controls, U+2060-U+206F, variation
 *       selectors, U+E0000-U+E0FFF and the rest of the property);
 *     - every format character (Cf), the tag characters U+E0000-E007F among them;
 *     - every non-spacing and enclosing mark (Mn, Me), U+0301 and U+20DD among them;
 *     - the Hangul fillers U+115F, U+1160, U+3164, U+FFA0 (named, though default-ignorable);
 *     - every lone surrogate (Cs);
 *     - every control character (Cc) EXCEPT the whitespace ones: TAB, LF, VT, FF and CR stay
 *       (every redactor reads them as a gap, \s, and the untrusted-text fence turns them into a
 *       space, so they keep two digits apart both before and after); U+0085 (NEL), a line break,
 *       becomes LF for the same reason. Every other Cc goes: U+0001-U+0008 (M2-Q6), U+000E-U+001F,
 *       DEL, ESC and the C1 controls. Removing them all, rather than the fence's escape
 *       sequences whole, leaves no control character for a later fence to drop and so join
 *       two halves of a card that a check saw apart.
 *  3. Every Unicode decimal digit (\p{Nd}) becomes its ASCII digit.
 *
 * The result is a fixed point of the untrusted-text fence's removals (untrusted_text.ts): the
 * fence removes Cc, Cs, Cf and default-ignorable characters, and none is left; and NFKC (which
 * the card redactor applies after this) brings none of them back. A server SHA-256 (64 lower-case
 * hex characters) holds none of these characters and passes unchanged.
 *
 * Fail closed: a value that is not a string, or a string the steps fail on, gives `ok: false`;
 * the caller then treats it as holding a card (the owner registry replaces it with the card
 * redaction mark). Pure and deterministic.
 *
 * Adoption by the speech path (normalizeSpokenText, redactCardNumbers): call digitNormalForm on
 * the text first and continue with its `text` (or redact the whole text when it is not `ok`);
 * normalizeSpokenText's own steps (NFKC, spaces, dashes) are compatible with it and may follow.
 */

export type DigitNormalForm =
	| { readonly ok: true; readonly text: string }
	| { readonly ok: false };

/** Whitespace controls that stay: a gap to every redactor and a space in the fence. */
const KEPT_CONTROLS: ReadonlySet<string> = new Set([
	"\t",
	"\n",
	"\v",
	"\f",
	"\r",
]);
const NEXT_LINE = "\u0085";

const REMOVED =
	/[\p{Cc}\p{Cs}\p{Cf}\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}ᅟᅠㅤﾠ\u{E0000}-\u{E007F}]/gu;
const NON_ASCII_DIGIT = /(?![0-9])\p{Nd}/gu;
const DIGIT = /\p{Nd}/u;

/** Unicode decimal digits come in contiguous runs of ten (0..9); find the run's zero. */
function asciiDigit(char: string): string {
	const code = char.codePointAt(0) ?? 0;
	let start = code;
	while (start > 0 && DIGIT.test(String.fromCodePoint(start - 1))) start--;
	return String((code - start) % 10);
}

function removedOrKept(char: string): string {
	if (KEPT_CONTROLS.has(char)) return char;
	return char === NEXT_LINE ? "\n" : "";
}

/** The text in the form every digit check reads it in (see above); not a string: not ok. */
export function digitNormalForm(text: unknown): DigitNormalForm {
	if (typeof text !== "string") return { ok: false };
	try {
		const out = text
			.normalize("NFC")
			.replace(REMOVED, removedOrKept)
			.replace(NON_ASCII_DIGIT, asciiDigit);
		return typeof out === "string" ? { ok: true, text: out } : { ok: false };
	} catch {
		return { ok: false };
	}
}

/**
 * D-150: the normal form is for detection only; what is stored is the original text with only the
 * found ranges replaced. `digitNormalFormMapped` gives the same `text` as digitNormalForm and, for
 * each UTF-16 code unit of it, the half-open range [start, end) of the original text it came from:
 * never inside a surrogate pair, both units of an astral character on the same range, characters
 * NFC joins on the whole joined range, NEL -> LF on NEL's range. Consecutive ranges are equal (one
 * original cluster) or ordered and disjoint. A normal span [a, b) maps back to
 * text.slice(origin[a][0], origin[b - 1][1]), which holds the removed characters inside the span;
 * every original character no range covers is one the normal form removes. Not a string, or a map
 * that does not rebuild exactly digitNormalForm's text: { ok: false } (the caller fails closed).
 */
export type DigitNormalFormMapped =
	| {
			readonly ok: true;
			readonly text: string;
			readonly origin: ReadonlyArray<readonly [number, number]>;
	  }
	| { readonly ok: false };

export type OriginRange = readonly [number, number];

/** A cluster joined beyond this many code units makes its whole segment one cluster. */
const MAX_CLUSTER_UNITS = 64;

function codePointUnits(text: string, index: number): number {
	const code = text.charCodeAt(index);
	if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
		const low = text.charCodeAt(index + 1);
		if (low >= 0xdc00 && low <= 0xdfff) return 2;
	}
	return 1;
}

/**
 * Clusters of one segment [start, end): each code point alone, joined to the cluster before it
 * when the step treats the two together differently than apart. Undefined when a cluster grows
 * past MAX_CLUSTER_UNITS.
 */
function clustersOf(
	input: string,
	start: number,
	end: number,
	step: (text: string) => string,
): { ranges: OriginRange[]; outs: string[] } | undefined {
	const ranges: OriginRange[] = [];
	const outs: string[] = [];
	let from = start;
	let to = start + codePointUnits(input, start);
	let out = step(input.slice(from, to));
	while (to < end) {
		const next = to + codePointUnits(input, to);
		const alone = step(input.slice(to, next));
		const joined = step(input.slice(from, next));
		if (joined === out + alone) {
			ranges.push([from, to]);
			outs.push(out);
			from = to;
			out = alone;
		} else {
			if (next - from > MAX_CLUSTER_UNITS) return undefined;
			out = joined;
		}
		to = next;
	}
	ranges.push([from, to]);
	outs.push(out);
	return { ranges, outs };
}

/**
 * The step's output with, per output code unit, the input range it came from. The step must
 * leave ASCII text as it is and act on parts cut before an ASCII character as on the whole (NFC,
 * NFKC and normalizeSpokenText do: no ASCII character changes, joins the one before it or is
 * reordered). So a run of ASCII maps to itself, each non-ASCII run (with the ASCII character just
 * before it, which may join it) is one segment, and a segment the step changes is split into
 * clusters where that gives the same output. Undefined when the parts do not rebuild the whole.
 */
export function mapThroughStep(
	input: string,
	step: (text: string) => string,
): { text: string; origin: OriginRange[] } | undefined {
	const whole = step(input);
	const origin: OriginRange[] = [];
	const asIs = (from: number, to: number): void => {
		for (let index = from; index < to; ) {
			const next = index + codePointUnits(input, index);
			const range: OriginRange = [index, next];
			for (let unit = index; unit < next; unit++) origin.push(range);
			index = next;
		}
	};
	if (whole === input) {
		asIs(0, input.length);
		return { text: whole, origin };
	}
	const memo = new Map<string, string>();
	const stepped = (part: string): string => {
		let out = memo.get(part);
		if (out === undefined) {
			out = step(part);
			if (memo.size < 4096) memo.set(part, out);
		}
		return out;
	};
	let text = "";
	for (let start = 0; start < input.length; ) {
		let ascii = start;
		while (ascii < input.length && input.charCodeAt(ascii) < 0x80) ascii++;
		if (ascii === input.length) {
			text += input.slice(start);
			asIs(start, ascii);
			break;
		}
		const from = ascii > start ? ascii - 1 : ascii;
		text += input.slice(start, from);
		asIs(start, from);
		let end = ascii;
		while (end < input.length && input.charCodeAt(end) >= 0x80)
			end += codePointUnits(input, end);
		const segment = input.slice(from, end);
		const segmentOut = stepped(segment);
		if (segmentOut === segment) {
			text += segment;
			asIs(from, end);
		} else {
			const found = clustersOf(input, from, end, stepped);
			const exact = found !== undefined && found.outs.join("") === segmentOut;
			const ranges: OriginRange[] = exact ? found.ranges : [[from, end]];
			const outs = exact ? found.outs : [segmentOut];
			for (const [index, range] of ranges.entries()) {
				const out = outs[index] ?? "";
				text += out;
				for (let unit = 0; unit < out.length; unit++) origin.push(range);
			}
		}
		start = end;
	}
	return text === whole ? { text, origin } : undefined;
}

/** What digitNormalForm's steps 2 and 3 change, one code point per match. */
const CHANGED = new RegExp(`${REMOVED.source}|${NON_ASCII_DIGIT.source}`, "gu");

/** digitNormalForm with each normal code unit's original range (see above). */
export function digitNormalFormMapped(text: unknown): DigitNormalFormMapped {
	const expected = digitNormalForm(text);
	if (!expected.ok || typeof text !== "string") return { ok: false };
	try {
		const composed = mapThroughStep(text, (part) => part.normalize("NFC"));
		if (composed === undefined) return { ok: false };
		const source = composed.text;
		let out = "";
		const origin: OriginRange[] = [];
		let cursor = 0;
		for (const match of source.matchAll(CHANGED)) {
			const at = match.index ?? 0;
			out += source.slice(cursor, at);
			for (let unit = cursor; unit < at; unit++) {
				const range = composed.origin[unit];
				if (range === undefined) return { ok: false };
				origin.push(range);
			}
			const range = composed.origin[at];
			if (range === undefined) return { ok: false };
			const formed = match[0]
				.replace(REMOVED, removedOrKept)
				.replace(NON_ASCII_DIGIT, asciiDigit);
			out += formed;
			for (let unit = 0; unit < formed.length; unit++) origin.push(range);
			cursor = at + match[0].length;
		}
		out += source.slice(cursor);
		for (let unit = cursor; unit < source.length; unit++) {
			const range = composed.origin[unit];
			if (range === undefined) return { ok: false };
			origin.push(range);
		}
		return out === expected.text
			? { ok: true, text: out, origin }
			: { ok: false };
	} catch {
		return { ok: false };
	}
}
