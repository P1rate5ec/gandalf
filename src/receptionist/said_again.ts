import type { TurnState } from "./session_core.js";

/*
 * A tool's words are spoken by code (K-02) and the model is told not to repeat them. A model that
 * repeats one anyway ("I've asked the team to call you back as soon as possible.") is not heard
 * twice. Narrow on purpose: the whole sentence must be one a tool said in this same turn, or that
 * and only a "soon". A sentence that says anything else, and any question, is said whole.
 */

const SOON = /^ (?:as soon as (?:possible|they can)|soon|shortly|right away)$/;

const plain = (sentence: string): string =>
	sentence
		.toLowerCase()
		.replace(/’/g, "'")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[.!]+$/, "");

export function rememberToolSentence(turn: TurnState, sentence: string): void {
	if (!/\?/.test(sentence)) turn.toolSentences.add(plain(sentence));
}

export function repeatsToolSentence(
	turn: TurnState,
	sentence: string,
): boolean {
	const words = plain(sentence);
	for (const said of turn.toolSentences)
		if (
			words === said ||
			(words.startsWith(said) && SOON.test(words.slice(said.length)))
		)
			return true;
	return false;
}
