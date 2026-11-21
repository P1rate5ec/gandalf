import { normalizeSpokenText } from "../safety/normalize_text.js";
import { SEPARATOR_WORDS } from "../safety/redact_card_numbers.js";

/**
 * SPR-3: the card redactor's own grammar of digit groups, mirrored exactly. The redactor
 * (`../safety/redact_card_numbers.ts`) does not export it, so it is copied here and the two
 * are tied by a property test (tests/unit/speech/protected_runs.test.ts): every string the
 * redactor redacts, and every same-shape string that fails the Luhn test, is protected here.
 *
 * The redactor's grammar, on `normalizeSpokenText(text)`:
 * - a group is a run of ASCII digits, or a digit word ("zero", "oh", "one" ... "nine") with an
 *   optional "double" or "triple" before it, any case;
 * - two groups join when the text between them is at most 24 characters of white space,
 *   `. , / -` and the separator words, and when a separator word is in it, both groups hold at
 *   most 6 digits;
 * - a run is a maximal chain of joined groups.
 * Here every run holding 13 or more digits is protected, with no Luhn test.
 *
 * The grammar runs on a normalised VIEW of the text that keeps, for every character of the
 * view, the span of the original text it came from. The view is built one cluster at a time
 * (a character with its combining marks), and it is checked against the redactor's own
 * normal form of the whole text; if they ever differ, the caller fails closed.
 */

export const LONG_DIGIT_RUN = 13;
const DIGIT_WORD = "zero|oh|one|two|three|four|five|six|seven|eight|nine";
const GROUP_PATTERN = new RegExp(
	String.raw`\d+|\b(?:(double|triple)\s+)?(${DIGIT_WORD})\b`,
	"gi",
);
const GROUP_GAP = new RegExp(
	String.raw`^(?:[\s.,/-]|\b(?:${SEPARATOR_WORDS})\b)*$`,
	"i",
);
const WORD_IN_GAP = new RegExp(String.raw`\b(?:${SEPARATOR_WORDS})\b`, "i");
const MAX_GAP_CHARS = 24;
const MAX_GROUP_DIGITS_ACROSS_WORD = 6;
const COMBINING_MARK = /^\p{M}$/u;

export interface NormalisedView {
	/** Equal to `normalizeSpokenText(text)` (checked by the caller). */
	readonly text: string;
	/** For each character of the view, the span of the source it came from. */
	readonly from: readonly number[];
	readonly to: readonly number[];
}

const isStripped = (char: string): boolean =>
	char.charCodeAt(0) >= 128 && normalizeSpokenText(char) === "";
const isMark = (char: string): boolean =>
	char.charCodeAt(0) >= 0x300 && COMBINING_MARK.test(char);

function codePointAt(text: string, index: number): string {
	const point = text.codePointAt(index) ?? 0;
	return String.fromCodePoint(point);
}

/** The redactor's normal form, built cluster by cluster with a map back to the source. */
export function normalisedView(text: string): NormalisedView {
	let view = "";
	const from: number[] = [];
	const to: number[] = [];
	let index = 0;
	while (index < text.length) {
		const first = codePointAt(text, index);
		if (isStripped(first)) {
			index += first.length;
			continue;
		}
		const start = index;
		let cluster = first;
		index += first.length;
		// Combining marks join the cluster, across any stripped (invisible) characters.
		for (let peek = index; peek < text.length; ) {
			const next = codePointAt(text, peek);
			if (isStripped(next)) {
				peek += next.length;
				continue;
			}
			if (!isMark(next)) break;
			cluster += next;
			peek += next.length;
			index = peek;
		}
		const normal =
			cluster.length === 1 && cluster.charCodeAt(0) < 128
				? cluster
				: normalizeSpokenText(cluster);
		view += normal;
		for (let unit = 0; unit < normal.length; unit++) {
			from.push(start);
			to.push(index);
		}
	}
	return { text: view, from, to };
}

interface Group {
	readonly start: number;
	readonly end: number;
	readonly digits: number;
}

function groupsOf(view: string): Group[] {
	const groups: Group[] = [];
	for (const match of view.matchAll(GROUP_PATTERN)) {
		const [raw, repeat, word] = match;
		const times =
			repeat === undefined ? 1 : repeat.toLowerCase() === "triple" ? 3 : 2;
		groups.push({
			start: match.index,
			end: match.index + raw.length,
			digits: word === undefined ? raw.length : times,
		});
	}
	return groups;
}

function joins(gap: string, left: Group, right: Group): boolean {
	if (gap.length > MAX_GAP_CHARS || !GROUP_GAP.test(gap)) return false;
	if (!WORD_IN_GAP.test(gap)) return true;
	return (
		left.digits <= MAX_GROUP_DIGITS_ACROSS_WORD &&
		right.digits <= MAX_GROUP_DIGITS_ACROSS_WORD
	);
}

/** Spans of the VIEW holding runs of 13 or more digits, in order. */
export function longRunsIn(view: string): { start: number; end: number }[] {
	const spans: { start: number; end: number }[] = [];
	let first: Group | undefined;
	let previous: Group | undefined;
	let digits = 0;
	const close = () => {
		if (
			first !== undefined &&
			previous !== undefined &&
			digits >= LONG_DIGIT_RUN
		)
			spans.push({ start: first.start, end: previous.end });
	};
	for (const group of groupsOf(view)) {
		if (
			previous === undefined ||
			group.start - previous.end > MAX_GAP_CHARS ||
			!joins(view.slice(previous.end, group.start), previous, group)
		) {
			close();
			first = group;
			digits = 0;
		}
		digits += group.digits;
		previous = group;
	}
	close();
	return spans;
}
