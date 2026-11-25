/*
 * Whether the owner states something, or denies or asks it (N-7): "not 500, 550" states 550 and
 * not 500. It reads the whole message around the place, so a "not" left out of a quote still
 * counts. A wording filter, not an understanding of meaning: where it cannot tell, the answer is
 * no, and the agent has to ask the owner. Text is lower case with straight apostrophes.
 */

const NEGATION = String.raw`\b(?:not|no|never|nor|neither|none|nothing|nobody|no one|cannot|hardly|nope|nah|non|refused?|(?:is|are|was|were|do|does|did|has|have|had|ca|wo|would|could|should|must|need|might|ai|sha)n'?t)\b`;
const ANY_NEGATION = new RegExp(NEGATION);
/** Before the place, these deny it as well; after it they only compare. */
const DENIES_WHAT_FOLLOWS = new RegExp(
	String.raw`${NEGATION}|\b(?:instead of|rather than|forget|doubt|unlikely|false|if|unless|whether|avoid|stop (?:charging|billing|using|adding))\b`,
);
const ENDS_IN_NEGATION = new RegExp(`${NEGATION}$`);

/* Ordinary phrases in which a negation denies nothing. */
const HARMLESS =
	/\b(?:do not|don'?t) forget(?: that| to)?\b|\bno (?:problem|worries|rush|hurry|doubt)\b|\bnot a problem\b|\b(?:job|invoice|estimate|order|unit|lot|house|item|permit|po|quote) no\b|^\s*no(?= (?:make|call|put|it|it's|i|we)\b)/g;
const LEAVES_OUT =
	/\bwith no\b|\bnot (?:counting|including|included|needed|required|urgent)\b|\bisn'?t included\b/g;
const blanked = (text: string, pattern: RegExp): string =>
	text.replace(pattern, (found) => " ".repeat(found.length));

const NUMBER = String.raw`(?:(?:the |a |an )?[$€£¥]?\s?(?:\d|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|a hundred|hundred)\b))`;
const OTHER_NUMBER = new RegExp(`^(?:and |but )?not ${NUMBER}`);

/** A "no" to what came before: "No, 550", "scratch that". */
const TAKES_BACK =
	/^(?:oh |um |uh )?(?:no|nope|nah)(?:$| (?:make|call|charge|put|it|it's|that|that's|i|we|way|chance|wait|sorry|actually|the|not|\$?\d))|^(?:scratch|strike) that\b|^never ?mind\b|^on second thoughts?\b|^correction\b/;
const ABOUT_WHAT_CAME_BEFORE =
	/\b(?:right|correct|true|sure|certain|way|chance|think|believe|agreed?|any ?more|longer|really|said|say|saying|mean|happening|enough|accurate|okay)\b|\b(?:charge|bill|use|quote|put|pay|price|book|do|accept|want)\w* (?:it|that|this|him|her|them)\b|\b(?:it|that|this|so)$/;
const WRONG =
	/\b(?:wrong|incorrect|false|untrue|mistake|too (?:much|low|high|little|cheap|expensive))\b/;

/** A clause that leaves its "not" hanging: what comes after the comma is still denied. */
const HANGS =
	/\b(?:think|believe|say|said|want|agree|mean|meant|charge|remember|recall|know|be|is|are|was|it|that|this|the|a|for|at|to|of|if|when)$/;
/** Words with which a clause after a denial says something of its own. */
const OWN_VERB =
	/\b(?:is|are|was|were|be|it's|that's|he's|she's|they're|pays?|paid|costs?|charge|make|call|put|set|use|bill|quote|price|mark|add|take|took|gives?|gave|got|sent|goes|comes|go with|say|said)\b/;
const STARTS_WITH_IT =
	/^(?:(?:and|but|so|just|only|then|now|please|a|the)\s)*$/;

const ABBREVIATION =
	/(?:^|[\s.(])(?:[a-z]|mr|mrs|ms|dr|st|ave|rd|blvd|no|approx|etc|vs|inc|ltd|jr|sr|sq|ft|lb|hr|min|max|est|eg|ie)$/;
const POLITE_REQUEST =
	/\b(?:can|could|would|will) you (?!(?:please |just |also )*(?:say|think|believe|know|tell)\b)/;

interface Part {
	readonly from: number;
	readonly to: number;
}

/** The sentences: the end marks are part of the sentence they end. */
function sentences(text: string): Part[] {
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
function clauses(text: string, whole: Part): Part[] {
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

const words = (text: string): string =>
	text
		.replace(/[.!?…"]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();

/** What is said after the place, in a clause of its own, takes it back. */
function deniesBefore(said: string, about_other: boolean): boolean {
	const clause = words(said);
	if (TAKES_BACK.test(clause)) return true;
	const left = words(blanked(blanked(clause, HARMLESS), LEAVES_OUT));
	if (WRONG.test(left)) return true;
	if (!ANY_NEGATION.test(left) || OTHER_NUMBER.test(left) || about_other)
		return false;
	return ENDS_IN_NEGATION.test(left) || ABOUT_WHAT_CAME_BEFORE.test(left);
}

/**
 * The words at `at` are stated. `text` is the whole message, with `hidden` phrases (the claim's
 * own wording, when that holds a negation) already blanked. `aside` finds what a later negation
 * may be about instead, such as tax when the place is an amount.
 */
export function plainlySaid(text: string, at: Part, aside?: RegExp): boolean {
	const all = sentences(text);
	const index = all.findIndex((s) => at.from >= s.from && at.from < s.to);
	const sentence = all[index];
	if (sentence === undefined || at.to > sentence.to) return false;
	if (
		/\?["')\]]*$/.test(text.slice(sentence.from, sentence.to)) &&
		!POLITE_REQUEST.test(text.slice(sentence.from, at.from))
	)
		return false;
	const parts = clauses(text, sentence);
	const mine = parts.findIndex((c) => at.from >= c.from && at.to <= c.to);
	const clause = parts[mine];
	if (clause === undefined) return false;

	const quiet = (part: Part) =>
		blanked(text.slice(part.from, part.to), HARMLESS);
	const before = quiet({ from: clause.from, to: at.from });
	if (DENIES_WHAT_FOLLOWS.test(before)) return false;

	const about_other = (said: string) => aside?.test(said) === true;
	const [next = "", ...rest] = text
		.slice(at.to, clause.to)
		.split(
			new RegExp(
				String.raw`\b(?:and|because|so|though|although|while)\b|(?=\bnot ${NUMBER})`,
			),
		);
	const same = words(blanked(blanked(next, HARMLESS), LEAVES_OUT));
	if (OTHER_NUMBER.test(same)) rest.unshift(next);
	else if (ANY_NEGATION.test(same) || WRONG.test(same)) return false;
	const following = all[index + 1];
	const later = [
		...rest,
		...parts.slice(mine + 1).map((p) => text.slice(p.from, p.to)),
		...(following === undefined
			? []
			: clauses(text, following)
					.slice(0, 1)
					.map((p) => text.slice(p.from, p.to))),
	];
	if (later.some((said) => deniesBefore(said, about_other(said)))) return false;

	const earlier = parts.slice(0, mine).flatMap((p) => {
		const said = words(blanked(quiet(p), LEAVES_OUT));
		return /^(?:no|nope|nah)$/.test(said) || !ANY_NEGATION.test(said)
			? []
			: [{ said, to: p.to }];
	});
	const first = earlier[0];
	if (first === undefined) return true;
	if (
		earlier.some(
			({ said }) => ENDS_IN_NEGATION.test(said) || HANGS.test(said),
		) ||
		/\b(?:or|nor|either)\b/.test(text.slice(first.to, sentence.to))
	)
		return false;
	return (
		STARTS_WITH_IT.test(`${words(before)} `.trimStart()) ||
		OWN_VERB.test(before)
	);
}
