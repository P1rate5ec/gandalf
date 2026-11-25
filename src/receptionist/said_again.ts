import type { TurnState } from "./session_core.js";

/*
 * A tool's words are spoken by code (K-02) and the model is told not to repeat them. A model that
 * repeats one anyway ("I've asked the team to call you back as soon as possible.") is not heard
 * twice. Narrow on purpose: only a sentence that a tool said in this same turn AND that only
 * reports a message passed on (the call-back sentence also with a "soon"). Everything else is said
 * whole, an exact repeat included: a tool also speaks the owner's safety script and answers, and
 * "Please leave the building right away." must never be lost (L-1).
 */

/** Reports with no instruction in them; the words of request_callback and record_request. */
const CALL_BACK = "i've asked the team to call you back";
const PASSED_ON =
	/^i've passed (?:your|that) (?:message|question|request|delivery message|message about work) to the team(?:, and someone will follow up with you)?$|^i've passed that to the team$/;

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
	if (words.startsWith(CALL_BACK))
		return (
			turn.toolSentences.has(CALL_BACK) &&
			(words === CALL_BACK || SOON.test(words.slice(CALL_BACK.length)))
		);
	return PASSED_ON.test(words) && turn.toolSentences.has(words);
}
