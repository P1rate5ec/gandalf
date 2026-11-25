/*
 * Whether the owner states something, or denies, conditions or asks it (N-7): "not 500, 550"
 * states 550 and not 500. It reads the whole message around the place, so a "not" left out of a
 * quote still counts; an amount has to pass price_statement.ts as well. A wording filter, not an
 * understanding of meaning: where it cannot tell, the answer is no, and the agent has to ask the
 * owner. Text is lower case with straight apostrophes.
 */

import {
	ANY_NEGATION,
	blanked,
	clauses,
	HARMLESS,
	LEAVES_OUT,
	NEGATION,
	NUMBER,
	OPENERS,
	type Part,
	sentences,
	words,
} from "./said_parts.js";

/** Before the place, these deny it as well; after it they only compare. */
export const DENIES_WHAT_FOLLOWS = new RegExp(
	String.raw`${NEGATION}|\b(?:instead of|rather than|forget|doubt|unlikely|false|if|unless|whether|avoid|stop (?:charging|billing|using|adding))\b`,
);
/** A condition anywhere in the sentence: it is not settled. */
const CONDITION =
	/\b(?:if|unless|whether|otherwise|else|provided|providing|assuming|suppose|supposing|depending|as long as|so long as|in case)\b/;
/** A question, with a mark or without one, as speech arrives. */
const ASKS =
	/^(?:is|are|am|was|were|does|did|should(?! be)|shall|would|could|can|will(?! be)|may|might|must|what|why|how|who|which|when|where)\b|^do (?:i|we|you|they)\b/;
const ENDS_IN_NEGATION = new RegExp(`${NEGATION}$`);

const OTHER_NUMBER = new RegExp(`^(?:and |but )?not ${NUMBER}`);

/** A "no" to what came before: "No, 550", "scratch that". */
const TAKES_BACK =
	/^(?:oh |um |uh )?(?:no|nope|nah)(?:$| (?:make|call|charge|put|it|it's|that|that's|i|we|way|chance|wait|sorry|actually|the|not|\$?\d))|^(?:scratch|strike|forget) (?:that|it)\b|^never ?mind\b|^on second thoughts?\b|^correction\b/;
const ABOUT_WHAT_CAME_BEFORE =
	/\b(?:right|correct|true|sure|certain|way|chance|think|believe|agreed?|any ?more|longer|really|said|say|saying|mean|happening|enough|accurate|okay)\b|\b(?:charge|bill|use|quote|put|pay|price|book|do|accept|want|like|buy)\w* (?:it|that|this|him|her|them)\b|\bso$/;
export const WRONG =
	/\b(?:wrong|incorrect|false|untrue|mistake|too (?:much|low|high|little|cheap|expensive))\b/;

/** A clause that leaves its "not" hanging: what comes after the comma is still denied. */
const HANGS =
	/\b(?:think|believe|say|said|want|agree|mean|meant|charge|remember|recall|know|be|is|are|was|it|that|this|the|a|for|at|to|of|if|when)$/;
/** Words with which a clause after a denial says something of its own. */
const OWN_VERB =
	/\b(?:is|are|was|were|be|it's|that's|he's|she's|they're|pays?|paid|costs?|charge|make|call|put|set|use|bill|quote|price|mark|add|take|took|gives?|gave|got|sent|goes|comes|go with|say|said)\b/;
const STARTS_WITH_IT =
	/^(?:(?:and|but|so|just|only|then|now|please|a|the)\s)*$/;

const POLITE_REQUEST =
	/\b(?:can|could|would|will) you (?!(?:please |just |also )*(?:say|think|believe|know|tell)\b)/;

/** The sentence without its openers ("so", "okay then"). */
function opened(text: string): string {
	let rest = words(text);
	for (let was = ""; was !== rest; ) {
		was = rest;
		rest = rest.replace(OPENERS, "");
	}
	return rest;
}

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
	const asked = text.slice(sentence.from, sentence.to);
	if (CONDITION.test(asked)) return false;
	const start = opened(text.slice(sentence.from, at.from));
	if (
		(/\?["')\]]*$/.test(asked) && !POLITE_REQUEST.test(start)) ||
		(ASKS.test(start) && !POLITE_REQUEST.test(start))
	)
		return false;
	/* "Do not use this price. 500": the sentence before points at it. */
	const previous = all[index - 1];
	if (start === "" && previous !== undefined) {
		const pointed = blanked(text.slice(previous.from, previous.to), HARMLESS);
		if (
			/\b(?:this|these|following|below)\b/.test(pointed) &&
			(ANY_NEGATION.test(pointed) || WRONG.test(pointed))
		)
			return false;
	}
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
	/* "500 or 550", "tax free or plus tax": one of two is neither. */
	if (
		parts.slice(mine, mine + 2).some((p, i) => {
			const said = words(text.slice(i === 0 ? at.to : p.from, p.to));
			return i === 0 ? /^(?:\w+ ){0,3}or\b/.test(said) : /^or\b/.test(said);
		}) ||
		/\bor(?: \w+)?$/.test(words(before))
	)
		return false;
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
	/* An amount's own words are closed (price_statement.ts). */
	if (aside !== undefined) return true;
	return (
		STARTS_WITH_IT.test(`${words(before)} `.trimStart()) ||
		OWN_VERB.test(before)
	);
}
