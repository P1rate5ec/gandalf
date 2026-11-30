/**
 * Words that make a commercial promise without a number. Spoken only when the ledger
 * was granted the term (FactLedger.allowTerm). Detection is lexical and biased toward
 * flagging; the replacement line is safe to hear.
 */
export const UNBACKED_COMMERCIAL_TERMS = [
	"free",
	"no charge",
	"no cost",
	"discount",
	"waive",
	"complimentary",
	"gratis",
	"on the house",
	"freebie",
	"rebate",
	"two for one",
	"buy one get one",
	"price of one",
	"no extra charge",
	"zero cost",
	"at cost",
	"on us",
	"throw in",
	"price match",
] as const;

export type CommercialTermMatch = {
	raw: string;
	start: number;
	end: number;
	/** The term a ledger must grant: the listed term, or "free <next word>". */
	term: string;
	/** The bare listed term, which also grants this match. */
	base_term: string;
};

const TERM_PATTERNS: Readonly<Record<string, RegExp>> = {
	free: /\bfree\b/gi,
	"no charge": /\bno\s+charge\b/gi,
	"no cost": /\bno\s+cost\b/gi,
	discount: /\bdiscount(?:s|ed|ing)?\b/gi,
	waive: /\bwaiv(?:e|es|ed|ing)\b/gi,
	complimentary: /\bcomplimentary\b/gi,
	gratis: /\bgratis\b/gi,
	"on the house": /\bon\s+the\s+house\b/gi,
	freebie: /\bfreebies?\b/gi,
	rebate: /\brebates?\b/gi,
	"two for one": /\b(?:two|2|three|3)\s*-?\s*for\s*-?\s*(?:one|1|two|2)\b/gi,
	"buy one get one": /\bbuy\s+(?:one|1)\s*,?\s*get\s+(?:one|1)\b|\bbogo\b/gi,
	"price of one": /\bfor\s+the\s+price\s+of\s+(?:one|1)\b/gi,
	"no extra charge": /\bno\s+(?:extra|additional)\s+(?:charge|cost)\b/gi,
	"zero cost": /\b(?:zero|nil)\s+(?:cost|charge|dollars)\b/gi,
	"at cost": /\bat\s+cost\b/gi,
	"on us": /\b(?:it'?s|is|be|that'?s)\s+on\s+us\b/gi,
	"throw in":
		/\bthrow(?:s|ing)?\s+(?:it\s+|that\s+|this\s+)?in\b|\bthrown\s+in\b/gi,
	"price match": /\bprice[\s-]+match(?:es|ed|ing)?\b/gi,
};

const AVAILABILITY_SUBJECTS = new Set([
	"you",
	"youre",
	"i",
	"im",
	"we",
	"were",
	"he",
	"hes",
	"she",
	"shes",
	"they",
	"theyre",
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
	"sunday",
	"tomorrow",
	"today",
	"tonight",
	"morning",
	"afternoon",
	"evening",
	"weekend",
]);
const NOT_COMMERCIAL_PREVIOUS = new Set([
	"feel",
	"toll",
	"hands",
	"hand",
	"care",
	"sugar",
	"gluten",
]);
const NOT_COMMERCIAL_NEXT = new Set([
	"to",
	"time",
	"moment",
	"minute",
	"minutes",
	"slot",
	"up",
]);

function wordBefore(text: string, position: number): string {
	return (
		/([a-z0-9']+)[\s-]*$/i
			.exec(text.slice(0, position))?.[1]
			?.toLowerCase()
			.replace(/'/g, "") ?? ""
	);
}

function wordAfterPosition(text: string, position: number): string {
	return (
		/^[\s-]*([a-z0-9']+)/i.exec(text.slice(position))?.[1]?.toLowerCase() ?? ""
	);
}

/** "Feel free", "toll-free", "Are you free Friday?" are ordinary speech, not promises. */
function isOrdinaryFree(text: string, start: number, end: number): boolean {
	const previous = wordBefore(text, start);
	const next = wordAfterPosition(text, end);
	return (
		NOT_COMMERCIAL_PREVIOUS.has(previous) ||
		AVAILABILITY_SUBJECTS.has(previous) ||
		NOT_COMMERCIAL_NEXT.has(next)
	);
}

/** Words that are not what a "free" is about: links, determiners, fillers. */
const NOT_A_SUBJECT = new Set([
	"a",
	"an",
	"the",
	"our",
	"your",
	"my",
	"their",
	"its",
	"this",
	"that",
	"these",
	"those",
	"all",
	"any",
	"both",
	"yes",
	"so",
	"also",
	"always",
	"of",
	"for",
	"to",
	"with",
	"and",
	"or",
	"in",
	"on",
	"at",
	"if",
	"as",
	"too",
	"now",
	"today",
	"here",
]);
/** "is free", "are always free", "'re free", "'s free": the copula right before a "free". */
const COPULA_BEFORE =
	/(?:\s(?:is|are)|(?<=[a-z])'(?:re|s))\s+(?:(?:always|completely|totally|also|still|all)\s+)*$/i;

/**
 * td-fix F-1 r2: another noun joined to a "free" ("a free estimate and installation",
 * "Estimates are free, plus delivery", "... delivery too", "... as well as delivery", "... with
 * delivery", "... and so is delivery", "Delivery and estimates are both free"). Anywhere in the
 * sentence: a "free" in such a sentence is never passed by a grant. Biased toward flagging.
 */
const JOINS_ANOTHER_NOUN =
	/\b(?:and|or|nor|plus|too|both|either|included|including|includes|with|along\s+with|as\s+well(?:\s+as)?|(?:so|as)\s+(?:is|are|was|were|will|would|does|do|did|can))\b|[&+]/i;

/** True when the sentence joins another noun to a commercial "free" (see JOINS_ANOTHER_NOUN). */
export function joinsAnotherNoun(text: string): boolean {
	return JOINS_ANOTHER_NOUN.test(text);
}

/** What may follow the free's subject phrase: a short scope ("for your deck"), then the end. */
const FREE_TAIL = /^(?:\s+(?:for|at|on|in|from|by|to)\b[^,;:]*)?[\s.!?]*$/i;
/** After "<subject> is/are free": nothing but "of charge" and the end of the sentence. */
const COPULA_TAIL = /^(?:\s+of\s+charge)?[\s.!?]*$/i;

/** "estimates" and "estimate" are one subject; "glass" stays "glass". */
function singular(word: string): string {
	return word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
		? word.slice(0, -1)
		: word;
}

function wordsOf(text: string): string[] {
	return text
		.toLowerCase()
		.replace(/'/g, "")
		.split(/[^a-z0-9]+/)
		.filter((word) => word !== "");
}

/**
 * The subject phrase in `words`: leading links and determiners dropped ("yes the estimate visit"
 * -> estimate visit), each word singular; empty when a link or filler sits inside the phrase
 * ("estimates for decks"), so nothing is guessed.
 */
function subjectPhrase(words: readonly string[]): string[] {
	let first = 0;
	while (first < words.length && NOT_A_SUBJECT.has(words[first] ?? "")) first++;
	const phrase = words.slice(first);
	if (phrase.some((word) => NOT_A_SUBJECT.has(word))) return [];
	return phrase.map(singular);
}

/**
 * td-fix F-1: the subject phrase a commercial "free" is about, in order, each word singular, so a
 * grant is tied to its subject ("estimate visit" granted by the business's estimates fact never
 * grants "free delivery"):
 * - "<subject> is/are free" with nothing after the free but "of charge": the subject in its
 *   clause ("Yes, our estimates are free" -> estimate);
 * - otherwise "free <subject>": the run of words after the free ("a free estimate visit" ->
 *   estimate visit), followed by nothing or one short scope ("for your deck");
 * - none (empty) when another noun is joined to it (joinsAnotherNoun), or when neither form fits;
 *   the term can then only pass by an exact grant, and never when another noun is joined.
 */
export function freeSubjects(
	text: string,
	match: CommercialTermMatch,
): string[] {
	if (match.base_term !== "free" || joinsAnotherNoun(text)) return [];
	const before = text.slice(0, match.start);
	const after = text.slice(match.end);
	const copula = COPULA_BEFORE.exec(before);
	if (copula !== null) {
		if (!COPULA_TAIL.test(after)) return [];
		const clause = before
			.slice(0, copula.index)
			.split(/[,;:.!?]/)
			.at(-1);
		return subjectPhrase(wordsOf(clause ?? ""));
	}
	const run = /^\s+([a-z0-9']+(?:\s+[a-z0-9']+)*)/i.exec(after);
	if (run === null) return [];
	const runText = run[1] ?? "";
	const tokens = [...runText.matchAll(/[a-z0-9']+/gi)];
	const link = tokens.findIndex((token) =>
		NOT_A_SUBJECT.has(token[0].toLowerCase().replace(/'/g, "")),
	);
	const subject = link === -1 ? tokens : tokens.slice(0, link);
	const last = subject.at(-1);
	if (last === undefined) return [];
	// After the subject words: a short scope or the end, never a further clause or noun.
	const rest = after.slice(
		run[0].length - runText.length + last.index + last[0].length,
	);
	if (!FREE_TAIL.test(rest)) return [];
	return subject.map((token) => singular(wordsOf(token[0]).join("")));
}

const FACT_SUBJECT_FREE =
	/^(.+?)\s+(?:is|are)\s+(?:(?:always|completely|totally|entirely|still|also)\s+)*free(?:\s+of\s+charge)?\s*[.!]?\s*$/i;

/**
 * td-fix F-1 r2: the subject phrase a configured fact's sentence says is free, only from the
 * plain "<subject> is/are free." form with nothing after the free ("Estimate visits are free."
 * -> estimate visit). Null for any other shape: a negation, a condition or scope ("... free in
 * the GTA", "In the GTA, ..."), a figure, a joined noun, or a subject with a link inside it.
 */
export function freeSubjectOfFact(sentence: string): string[] | null {
	const plain = FACT_SUBJECT_FREE.exec(sentence.trim());
	if (plain === null) return null;
	const subject = plain[1] ?? "";
	if (/[^a-z\s'-]/i.test(subject) || joinsAnotherNoun(subject)) return null;
	const phrase = subjectPhrase(wordsOf(subject));
	return phrase.length > 0 ? phrase : null;
}

export function findCommercialTerms(text: string): CommercialTermMatch[] {
	const found: CommercialTermMatch[] = [];
	for (const baseTerm of UNBACKED_COMMERCIAL_TERMS) {
		const pattern = TERM_PATTERNS[baseTerm];
		if (!pattern) continue;
		for (const match of text.matchAll(pattern)) {
			const start = match.index;
			const end = start + match[0].length;
			if (baseTerm === "free") {
				if (isOrdinaryFree(text, start, end)) continue;
				const next = wordAfterPosition(text, end);
				found.push({
					raw: match[0],
					start,
					end,
					term: next ? `free ${next}` : "free",
					base_term: "free",
				});
			} else {
				found.push({
					raw: match[0],
					start,
					end,
					term: baseTerm,
					base_term: baseTerm,
				});
			}
		}
	}
	return found.sort((a, b) => a.start - b.start);
}
