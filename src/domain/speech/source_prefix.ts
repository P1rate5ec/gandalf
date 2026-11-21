import type { HeardPrefix, SpeechRendering, SpokenWord } from "./types.js";
import { isContent, wordKey } from "./word_keys.js";

/**
 * From what the caller heard back to the text the brain sent (SPR-5, SPR-6).
 *
 * A transport plays `spoken` and learns how much of it was heard before the caller cut in or
 * the call dropped. The brain's `/spoken` report must be a word-prefix of the WRITTEN text it
 * emitted. Each function here gives that prefix, from whatever the transport has:
 *
 * - `sourcePrefixForSegments(result, n)`: the engine reported marks, and the first `n`
 *   segments were played (see `toSsml(result, { marks: true })`);
 * - `sourcePrefixForWords(result, n)`: word timings say the first `n` spoken words were played
 *   (pause tokens are not words; see `spokenWords`);
 * - `sourcePrefixForHeardText(result, heard)`: the heard text, compared as the brain keys words
 *   (case, white space, punctuation and pause tokens ignored); a part-heard last word is not
 *   counted;
 * - `sourcePrefixForLength(result, n)`: the first `n` characters of `spoken` were played.
 *
 * A segment is heard when its last letter or digit was: trailing punctuation and pause tokens
 * are not required, so an absorbed full stop ("10:30 a.m.") never drops it. The prefix runs up
 * to the first segment holding a letter or digit that was not heard, and never stops inside a
 * word as the brain counts words (runs between white space) unless only punctuation is cut
 * off: "re-check" half heard as "re" is given back as not heard. When every such segment was
 * heard, `complete` is true and the prefix is the whole text.
 */

const WHITE_SPACE = /\s/;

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

/** The prefix when everything up to `heardTo` in `spoken` was heard. */
function prefixAt(result: SpeechRendering, heardTo: number): HeardPrefix {
	const { segments, text } = result;
	let heardAny = false;
	let firstUnheard = -1;
	for (const [index, segment] of segments.entries()) {
		if (segment.spokenContentEnd === segment.spokenStart) continue;
		if (segment.spokenContentEnd <= heardTo) {
			heardAny = true;
			continue;
		}
		firstUnheard = index;
		break;
	}
	if (firstUnheard < 0)
		return { prefix: text, segmentsHeard: segments.length, complete: true };
	if (!heardAny) return { prefix: "", segmentsHeard: 0, complete: false };
	const cut = alignToWord(text, segments[firstUnheard]?.sourceStart ?? 0);
	let segmentsHeard = 0;
	while (
		(segments[segmentsHeard]?.sourceEnd ?? Number.POSITIVE_INFINITY) <= cut
	)
		segmentsHeard++;
	return { prefix: text.slice(0, cut), segmentsHeard, complete: false };
}

/** The first `heardLength` characters of `result.spoken` were played. */
export function sourcePrefixForLength(
	result: SpeechRendering,
	heardLength: number,
): HeardPrefix {
	return prefixAt(result, heardLength > 0 ? heardLength : -1);
}

/** The first `segmentsHeard` segments were played (an engine reported their marks). */
export function sourcePrefixForSegments(
	result: SpeechRendering,
	segmentsHeard: number,
): HeardPrefix {
	const count = Math.min(Math.floor(segmentsHeard), result.segments.length);
	const last = count > 0 ? result.segments[count - 1] : undefined;
	return prefixAt(result, last === undefined ? -1 : last.spokenEnd);
}

/**
 * The spoken words, as word timings report them: runs between white space, split at every
 * pause, with the brain's key; a run whose key is empty (a dash, a comma) is not a word.
 */
export function spokenWords(result: SpeechRendering): SpokenWord[] {
	const found: SpokenWord[] = [];
	let text = "";
	let contentEnd = -1;
	let segmentOfContent = -1;
	const flush = () => {
		if (contentEnd >= 0) {
			const key = wordKey(text);
			if (key !== "")
				found.push({
					text,
					key,
					segment: segmentOfContent,
					spokenEnd: contentEnd,
				});
		}
		text = "";
		contentEnd = -1;
	};
	for (const [index, segment] of result.segments.entries()) {
		let position = segment.spokenStart;
		for (const piece of segment.pieces) {
			if (piece.kind === "pause") {
				flush();
				position += result.pauseTokens[piece.strength].length;
				continue;
			}
			const words = piece.text;
			for (let at = 0; at < words.length; ) {
				const length = (words.codePointAt(at) ?? 0) > 0xffff ? 2 : 1;
				const point = words.slice(at, at + length);
				at += length;
				if (WHITE_SPACE.test(point)) {
					flush();
					continue;
				}
				text += point;
				if (isContent(point)) {
					contentEnd = position + at;
					segmentOfContent = index;
				}
			}
			position += words.length;
		}
	}
	flush();
	return found;
}

function prefixForWords(
	result: SpeechRendering,
	words: readonly SpokenWord[],
	wordsHeard: number,
): HeardPrefix {
	const count = Math.min(Math.floor(wordsHeard), words.length);
	const last = count > 0 ? words[count - 1] : undefined;
	return prefixAt(result, last === undefined ? -1 : last.spokenEnd);
}

/** The first `wordsHeard` spoken words were played (pause tokens are not counted). */
export function sourcePrefixForWords(
	result: SpeechRendering,
	wordsHeard: number,
): HeardPrefix {
	return prefixForWords(result, spokenWords(result), wordsHeard);
}

/**
 * The caller heard `heard`. It is compared with the spoken words as the brain keys words: the
 * letters and digits of both, in order, so case, white space, punctuation and pause tokens do
 * not matter. Only whole spoken words count: a part-heard last word is not heard.
 */
export function sourcePrefixForHeardText(
	result: SpeechRendering,
	heard: string,
): HeardPrefix {
	const words = spokenWords(result);
	const stream = heard.split(/\s+/).map(wordKey).join("");
	let offset = 0;
	let count = 0;
	for (const word of words) {
		if (!stream.startsWith(word.key, offset)) break;
		offset += word.key.length;
		count++;
	}
	return prefixForWords(result, words, count);
}
