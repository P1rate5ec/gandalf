import type { SpeechRendering } from "./types.js";

/**
 * From what the caller heard back to the text the brain sent.
 *
 * A transport plays `spoken` and learns how much of it was heard before the caller cut in
 * or the call dropped. The brain's `/spoken` report must be a word-prefix of the WRITTEN
 * text it emitted. These functions give that prefix: the source text of every segment whose
 * spoken words were heard in full, in order. A segment heard only in part (half an amount,
 * half a phone number, half a word) is not included, and nothing after it is.
 *
 * The brain counts words as runs of characters between white space (K-07,
 * `src/receptionist/spoken_prefix.ts`), so the prefix also never stops inside such a word
 * unless only punctuation is cut off: "re-check" half heard as "re" is given back as not
 * heard, while "back" without its full stop is "back".
 */

const WHITE_SPACE = /\s/;

/** The brain's key of a word: letters and digits only, in NFKC lower case. */
function wordKey(word: string): string {
	return word
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, "");
}

/** Moves `end` back to the start of the white-space-delimited word it cuts, if it cuts one. */
function alignToWord(text: string, end: number): number {
	if (end <= 0 || end >= text.length) return end;
	if (
		WHITE_SPACE.test(text[end] ?? "") ||
		WHITE_SPACE.test(text[end - 1] ?? "")
	)
		return end;
	let start = end;
	while (start > 0 && !WHITE_SPACE.test(text[start - 1] ?? "")) start--;
	let stop = end;
	while (stop < text.length && !WHITE_SPACE.test(text[stop] ?? "")) stop++;
	// Only closing punctuation is missing: the word itself was heard.
	if (wordKey(text.slice(start, end)) === wordKey(text.slice(start, stop)))
		return end;
	return start;
}

/** The prefix of `result.text` whose rendering lies wholly inside the first `heardLength` characters of `result.spoken`. */
export function sourcePrefixForLength(
	result: SpeechRendering,
	heardLength: number,
): string {
	const { segments, text } = result;
	if (!(heardLength > 0)) return "";
	// Binary search: the number of leading segments that end at or before the cut.
	let low = 0;
	let high = segments.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		const segment = segments[middle];
		if (segment !== undefined && segment.spokenEnd <= heardLength)
			low = middle + 1;
		else high = middle;
	}
	const last = segments[low - 1];
	return last === undefined
		? ""
		: text.slice(0, alignToWord(text, last.sourceEnd));
}

/**
 * The same for the heard text itself. `heardSpokenPrefix` should be a prefix of
 * `result.spoken`, character for character; if it stops agreeing somewhere, only the part
 * that agrees counts as heard.
 */
export function sourcePrefixFor(
	result: SpeechRendering,
	heardSpokenPrefix: string,
): string {
	const { spoken } = result;
	const limit = Math.min(spoken.length, heardSpokenPrefix.length);
	let agreed = 0;
	while (
		agreed < limit &&
		spoken.charCodeAt(agreed) === heardSpokenPrefix.charCodeAt(agreed)
	)
		agreed++;
	return sourcePrefixForLength(result, agreed);
}
