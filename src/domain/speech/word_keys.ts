/**
 * Words as the brain counts them (K-07, src/receptionist/spoken_prefix.ts): runs between white
 * space, keyed by their NFKC lower-case form with everything but letters and digits removed.
 * A character is "content" when its NFKC form holds a letter or a digit: a segment or word is
 * heard when its last content character is.
 */

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]/gu;

/** The brain's key of a word: letters and digits only, in NFKC lower case. */
export function wordKey(word: string): string {
	return word.normalize("NFKC").toLowerCase().replace(NOT_LETTER_OR_DIGIT, "");
}

/** True when one code point counts as a letter or digit to the brain. */
export function isContent(point: string): boolean {
	const code = point.charCodeAt(0);
	if (code < 128)
		return (
			(code >= 48 && code <= 57) ||
			(code >= 65 && code <= 90) ||
			(code >= 97 && code <= 122)
		);
	return LETTER_OR_DIGIT.test(point.normalize("NFKC"));
}

/** The start of the code point that ends at `end` (a surrogate pair is one). */
export function pointStart(text: string, end: number): number {
	const low = text.charCodeAt(end - 1);
	if (end >= 2 && low >= 0xdc00 && low <= 0xdfff) {
		const high = text.charCodeAt(end - 2);
		if (high >= 0xd800 && high <= 0xdbff) return end - 2;
	}
	return end - 1;
}

/** Just after the last content character of `text`, or 0 when it holds none. */
export function contentLength(text: string): number {
	for (let end = text.length; end > 0; ) {
		const start = pointStart(text, end);
		if (isContent(text.slice(start, end))) return end;
		end = start;
	}
	return 0;
}
