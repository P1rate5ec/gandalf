/**
 * K-07: a report of what the caller heard is accepted only when it is a word-prefix of the
 * text the brain emitted for that turn. Words are whitespace tokens; a word's key is its NFKC
 * lower-case form with every character that is not a letter or a digit removed. Words whose
 * key is empty (a dash, an ellipsis) are skipped on both sides.
 */

function tokens(text: string): string[] {
	return text.split(/\s+/).filter((w) => w !== "");
}

function keyOf(word: string): string {
	return word
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, "");
}

function keys(text: string): string[] {
	return tokens(text)
		.map(keyOf)
		.filter((k) => k !== "");
}

/** Emitted words the report covers, and the emitted word count; undefined when not a word-prefix. */
export function matchWordPrefix(
	reported: string,
	emitted: string,
	allowPartialLast: boolean,
): { covered: number; total: number } | undefined {
	const said = keys(reported);
	const sent = keys(emitted);
	const total = sent.length;
	for (let i = 0; i < said.length; i++) {
		const word = said[i] as string;
		const expected = sent[i];
		if (word === expected) continue;
		// A cut-off last word (the caller barged in mid-word) is accepted and not counted.
		const isLast = i === said.length - 1;
		if (
			isLast &&
			allowPartialLast &&
			expected !== undefined &&
			word.length < expected.length &&
			expected.startsWith(word)
		)
			return { covered: i, total };
		return undefined;
	}
	return { covered: said.length, total };
}

/**
 * The emitted text's tokens up to and including its `covered`-th keyed word, joined by single
 * spaces; every token when the report covers every keyed word. Tokens with an empty key between
 * covered words are kept, so the result splits into the same words the history holds.
 */
export function coveredText(emitted: string, covered: number): string {
	const all = tokens(emitted);
	if (covered >= keys(emitted).length) return all.join(" ");
	const taken: string[] = [];
	let counted = 0;
	for (const token of all) {
		if (counted === covered) break;
		taken.push(token);
		if (keyOf(token) !== "") counted++;
	}
	return taken.join(" ");
}
