/**
 * What a transport reports to `/spoken`. The brain compares a report with the text it emitted
 * for the turn, word by word, where a word is a whitespace-separated token (case and
 * punctuation ignored: src/receptionist/spoken_prefix.ts). So the text of a turn is its `say`
 * lines joined by one space, and what a caller heard before cutting in is the first words of
 * that text, exactly as emitted.
 */

const words = (text: string): string[] =>
	text.split(/\s+/).filter((word) => word !== "");

/** The emitted text of one turn: its `say` lines, in order, joined by one space. */
export function emittedText(says: readonly string[]): string {
	return says.join(" ");
}

export interface WordPrefix {
	/** The first `heard` words, as emitted, joined by single spaces. */
	readonly text: string;
	readonly heard: number;
	/** The number of words in the whole text. */
	readonly total: number;
}

/** The first `count` words of `text` (all of them when it has fewer). */
export function wordPrefix(text: string, count: number): WordPrefix {
	if (!Number.isInteger(count) || count < 0)
		throw new RangeError("a word count is a whole number, zero or more");
	const all = words(text);
	const taken = all.slice(0, count);
	return { text: taken.join(" "), heard: taken.length, total: all.length };
}
