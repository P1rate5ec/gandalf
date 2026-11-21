import { normalizeSpokenText } from "../safety/normalize_text.js";
import { LONG_DIGIT_RUN, longRunsIn, normalisedView } from "./card_grammar.js";
import type { Note } from "./types.js";

/**
 * The first pass over the text: runs that may be a payment-card number. This layer must never
 * make one easier to say, so such a run is found before any renderer runs and is copied
 * exactly as written, with a note, and marked not speakable.
 *
 * A run is what the card redactor itself counts as one (see card_grammar.ts): digit groups and
 * digit words joined by white space, `. , / -` and separator words, 13 or more digits, with no
 * Luhn test. The protected span is widened to whole white-space-delimited words, so a token
 * that touches the run ("$1,249.50 and ...") is never cut in two.
 */

export { LONG_DIGIT_RUN };

const DECIMAL_DIGIT = /^\p{Nd}$/u;
const WHITE_SPACE = /\s/;

export interface DigitRun {
	readonly start: number;
	readonly end: number;
}

/** The UTF-16 length of a non-ASCII decimal digit at `index`, or 0. */
function nonAsciiDigitLength(text: string, index: number): 0 | 1 | 2 {
	// The first decimal digit outside ASCII is U+0660.
	if (!(text.charCodeAt(index) >= 0x660)) return 0;
	const point = text.codePointAt(index) ?? 0;
	if (!DECIMAL_DIGIT.test(String.fromCodePoint(point))) return 0;
	return point > 0xffff ? 2 : 1;
}

function nonAsciiNote(text: string): Note | undefined {
	let count = 0;
	let start = -1;
	let end = -1;
	for (let index = 0; index < text.length; ) {
		const length = nonAsciiDigitLength(text, index);
		if (length === 0) {
			index++;
			continue;
		}
		if (count++ === 0) start = index;
		index += length;
		end = index;
	}
	return count === 0
		? undefined
		: {
				kind: "non_ascii_digits",
				sourceStart: start,
				sourceEnd: end,
				detail: `${count} digit characters outside ASCII are left as written, never read as numbers`,
			};
}

/** Widens each span to whole white-space-delimited words and merges spans that then touch. */
function widened(text: string, spans: readonly DigitRun[]): DigitRun[] {
	const runs: DigitRun[] = [];
	for (const span of spans) {
		const previous = runs.at(-1);
		const floor = previous?.end ?? 0;
		let start = span.start;
		while (start > floor && !WHITE_SPACE.test(text[start - 1] ?? " ")) start--;
		let end = span.end;
		while (end < text.length && !WHITE_SPACE.test(text[end] ?? " ")) end++;
		if (previous !== undefined && start <= previous.end)
			runs[runs.length - 1] = { start: previous.start, end };
		else runs.push({ start, end });
	}
	return runs;
}

export function findLongDigitRuns(text: string): {
	runs: DigitRun[];
	nonAscii: Note | undefined;
	operations: number;
} {
	const view = normalisedView(text);
	const normal = normalizeSpokenText(text);
	let spans: DigitRun[];
	if (view.text === normal) {
		spans = longRunsIn(view.text).map((span) => ({
			start: view.from[span.start] ?? 0,
			end: view.to[span.end - 1] ?? text.length,
		}));
	} else {
		// The cluster-by-cluster view did not reproduce the redactor's normal form: positions
		// cannot be trusted, so a long run anywhere protects the whole text.
		spans =
			longRunsIn(normal).length > 0 ? [{ start: 0, end: text.length }] : [];
	}
	const runs = widened(text, spans);
	const covered = runs.reduce((sum, run) => sum + (run.end - run.start), 0);
	return {
		runs,
		nonAscii: nonAsciiNote(text),
		operations: 2 * text.length + view.text.length + covered,
	};
}
