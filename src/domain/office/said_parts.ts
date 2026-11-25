/* How a message of the owner's is cut up for plainly_said.ts and price_statement.ts. */

export const NEGATION = String.raw`\b(?:not|no|never|nor|neither|none|nothing|nobody|no one|cannot|hardly|nope|nah|non|n't|refused?|(?:is|are|was|were|do|does|did|has|have|had|ca|wo|would|could|should|must|need|might|ai|sha)n'?t)\b`;

export const ANY_NEGATION = new RegExp(NEGATION);
export const NUMBER = String.raw`(?:(?:the |a |an )?[$€£¥]?\s?(?:\d|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|a hundred|hundred)\b))`;

/** How a sentence may begin without saying anything yet. */
export const OPENERS =
	/^(?:ok|okay|yes|yeah|yep|yup|sure|right|alright|all right|no|nope|nah|well|now|then|just|only|so|and|but|please|also|actually|sorry|i mean|i meant|i said|wait|hold on|correction|on second thoughts?|scratch that|rather|instead|hi|hello|hey|thanks|let's|in total|total|all in)\b\s*/;
/** A request put as a question. */
export const POLITELY =
	/^(?:can|could|would|will) you (?:please |just |also )*(?!say\b|think\b|believe\b|know\b|tell\b)/;

/* Ordinary phrases in which a negation denies nothing. */
export const HARMLESS =
	/\b(?:do not|don'?t) forget(?: that| to)?\b|\bno (?:problem|worries|rush|hurry|doubt)\b|\band no (?:less|more)\b|\bnot a problem\b|\b(?:job|invoice|estimate|order|unit|lot|house|item|permit|po|quote) no\b|^\s*no(?= (?:make|call|put|it|it's|i|we)\b)/g;
export const LEAVES_OUT =
	/\bwith no\b|\bnot (?:counting|including|included|needed|required|urgent)\b|\bisn'?t included\b/g;
export const blanked = (text: string, pattern: RegExp): string =>
	text.replace(pattern, (found) => " ".repeat(found.length));

const ABBREVIATION =
	/(?:^|[\s.(])(?:[a-z]|mr|mrs|ms|dr|st|ave|rd|blvd|no|approx|etc|vs|inc|ltd|jr|sr|sq|ft|lb|hr|min|max|est|eg|ie)$/;

export interface Part {
	readonly from: number;
	readonly to: number;
}

/** The sentences: the end marks are part of the sentence they end. */
export function sentences(text: string): Part[] {
	const out: Part[] = [];
	let from = 0;
	for (const mark of text.matchAll(/[.!?…]+["')\]]*(?=\s|$)/g)) {
		if (mark[0] === "." && ABBREVIATION.test(text.slice(from, mark.index)))
			continue;
		out.push({ from, to: mark.index + mark[0].length });
		from = mark.index + mark[0].length;
	}
	if (from < text.length) out.push({ from, to: text.length });
	return out;
}

/** The clauses of a sentence. A comma in a number, and a colon, part nothing. */
export function clauses(text: string, whole: Part): Part[] {
	const out: Part[] = [];
	let from = whole.from;
	const body = text.slice(whole.from, whole.to);
	for (const mark of body.matchAll(
		/,(?!\d{3}(?!\d))|(?<!\d),|[;()\n]|\s-+\s|\b(?:but|so)\b/g,
	)) {
		out.push({ from, to: whole.from + mark.index });
		from = whole.from + mark.index + mark[0].length;
	}
	out.push({ from, to: whole.to });
	return out;
}

export const partAt = (parts: readonly Part[], at: Part): Part | undefined =>
	parts.find((p) => at.from >= p.from && at.to <= p.to);

export const words = (text: string): string =>
	text
		.replace(/[.!?…"]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
