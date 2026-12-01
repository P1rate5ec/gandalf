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
 * delivery", "... and so is delivery", "Delivery and estimates are both free"). Used on a
 * configured fact's subject; a spoken "free" is checked by freeJoinsAnotherNoun instead.
 */
const JOINS_ANOTHER_NOUN =
	/\b(?:and|or|nor|plus|too|both|either|included|including|includes|with|along\s+with|as\s+well(?:\s+as)?|(?:so|as)\s+(?:is|are|was|were|will|would|does|do|did|can))\b|[&+]/i;

/** True when `text` joins another noun (see JOINS_ANOTHER_NOUN). */
export function joinsAnotherNoun(text: string): boolean {
	return JOINS_ANOTHER_NOUN.test(text);
}

/**
 * td-fix O-1: words that add something to a "free" wherever they sit in its sentence, before or
 * after it ("plus delivery", "delivery too", "and so is delivery", "delivery is included").
 * td-fix r4 (N-5): words that carry the free over to another thing ("it's the same for
 * delivery", "it applies to delivery", "it extends to installation", "delivery bundled in",
 * "likewise"). Never "and" / "or" / "with" alone (see freeTail).
 */
const ADDS_TO_FREE =
	/\b(?:nor|plus|too|both|either|included|including|includes|along\s+with|together\s+with|as\s+well(?:\s+as)?|(?:so|as)\s+(?:is|are|was|were|will|would|does|do|did|can)|same|likewise|appl(?:y|ies|ied)|extends?|extended|bundled?)\b|[&+]/i;
/** A clause of its own that brings another thing in ("and we include delivery"). */
const CLAUSE_ADDS = /\b(?:include|covers?|covered)\b/i;
/** Who a free estimate is "with": a person, never a thing ("with us", "with our estimator"). */
const WITH_PERSON =
	/^\s*with\s+(?:us|me|you|someone|somebody|(?:one\s+of\s+)?(?:our|the|an?|your)\s+(?:own\s+)?(?:estimators?|team|crew|staff|technicians?|specialists?|experts?))\b/i;
/** A person opening a clause of its own ("and an estimator comes out to measure"). */
const PERSON_START =
	/^(?:someone|somebody|(?:one\s+of\s+)?(?:our|the|an?)\s+(?:own\s+)?(?:estimators?|team|crew|staff|technicians?|specialists?|experts?))\b/i;
/** A scope after "free <subject>": "for your deck, fence or porch", "by our estimator". */
const SCOPE_START = /^\s*,?\s*(?:for|at|on|in|from|by|to)\b/i;
/** td-fix r4 (N-1): where a scope ends: a comma, semicolon, colon or a spaced dash. */
const SEPARATOR = /[,;:]|\s-|-\s/;
/** td-fix r4 (N-4): where a clause of its own ends: a separator or a coordinator. */
const CLAUSE_END = /[,;:]|\s-|-\s|\b(?:and|or|but|so|then|nor|plus)\b/i;
/** Words a scope's "or" alternatives may not hold ("for your deck, fence or porch" may). */
const NOT_AN_ALTERNATIVE = /\b(?:and|but|so|then|nor|plus|with)\b/i;
/** A spoken yes after the phrase: "Free estimates, yes." */
const FILLER =
	/^(?:yes|sure|absolutely|definitely|certainly|of\s+course)\s*(?=[,;:.!?-]|$)/i;
/** Separators and coordinators between the free's phrase and what follows it. */
const LINK = /^(?:\s*[,;:-])*\s*(?:(?:and|or|but|so|then|nor)\b(?:\s*,)?\s*)*/i;
/** A pronoun opening a clause of its own (apostrophes removed: "theres", "well", "lets"). */
const PRONOUN_START = new Set([
	"i",
	"im",
	"ill",
	"id",
	"ive",
	"we",
	"were",
	"well",
	"wed",
	"weve",
	"you",
	"youre",
	"youll",
	"youd",
	"it",
	"its",
	"itll",
	"they",
	"theyre",
	"theyll",
	"he",
	"she",
	"there",
	"theres",
	"lets",
]);
/** A verb opening a clause or a coordinated verb ("or have someone call you", "and take ..."). */
const CLAUSE_VERB = new Set([
	"want",
	"would",
	"shall",
	"should",
	"can",
	"could",
	"will",
	"may",
	"might",
	"do",
	"does",
	"is",
	"are",
	"have",
	"take",
	"book",
	"schedule",
	"set",
	"call",
	"measure",
	"see",
	"check",
	"talk",
	"speak",
	"discuss",
	"let",
	"leave",
	"need",
	"where",
]);
/** Right after "free <subject>" with no separator: a verb of the free's own clause only. */
const DIRECT_VERB = new Set([
	"is",
	"are",
	"was",
	"will",
	"would",
	"can",
	"could",
	"should",
	"booked",
	"scheduled",
	"arranged",
]);
/** Words before the subject that describe it without changing it ("a free on-site estimate"). */
const MODIFIER = new Set([
	"onsite",
	"on-site",
	"in-home",
	"in-person",
	"no-obligation",
]);

/**
 * The first token of `text`, hyphenated words whole ("set-up"), lower case with "'" for any
 * apostrophe ("it's", "its" stay apart).
 */
const firstToken = (text: string): string =>
	/^([a-z0-9'’]+(?:-[a-z0-9'’]+)*)/i
		.exec(text)?.[1]
		?.toLowerCase()
		.replace(/’/g, "'") ?? "";

/**
 * Verbs that are nouns too ("schedule changes", "call-outs"): after "and / or" they open a
 * clause of their own only when something before the free carries the sentence ("We can set up
 * a free estimate visit and take measurements"), never in "Free estimates and schedule changes."
 */
const NOUN_TOO = new Set([
	"have",
	"take",
	"book",
	"schedule",
	"set",
	"call",
	"measure",
	"see",
	"check",
	"talk",
	"speak",
	"discuss",
	"let",
	"leave",
	"need",
	"want",
]);

/** True when a token opens a clause of its own (see freeTail). */
function opensOwnClause(
	clause: string,
	link: string,
	headless: boolean,
): boolean {
	const token = firstToken(clause);
	// td-fix r4 (N-2): a hyphenated word is a noun ("set-up"); "its" is not "it's".
	if (token.includes("-") || token === "its") return false;
	const word = token.replace(/'/g, "");
	if (link.trim() === "") return DIRECT_VERB.has(word);
	if (PRONOUN_START.has(word) || PERSON_START.test(clause)) return true;
	if (!CLAUSE_VERB.has(word)) return false;
	return !(headless && /\b(?:and|or)\b/i.test(link) && NOUN_TOO.has(word));
}

/** Every "with" in `text` is a person ("with us", "with our estimator"). */
function withsArePeople(text: string): boolean {
	return [...text.matchAll(/\bwith\b/gi)].every((w) =>
		WITH_PERSON.test(text.slice(w.index)),
	);
}

/** Index of the first match of `pattern` in `text` at or after `from`; else text.length. */
function indexFrom(text: string, pattern: RegExp, from: number): number {
	const found = pattern.exec(text.slice(from));
	return found === null ? text.length : from + found.index;
}

/**
 * td-fix r4 (N-1): after a scope's comma, a run of alternatives joined by "or" only and opened by
 * no link, pronoun or verb is still the scope ("for your deck, fence or porch"). What follows it.
 */
function afterAlternatives(text: string): string {
	const run = /^\s*,\s*([^,;:.!?]*)/.exec(text);
	const body = run?.[1] ?? "";
	if (
		run === null ||
		/\s-|-\s/.test(body) ||
		!/\bor\b/i.test(body) ||
		NOT_AN_ALTERNATIVE.test(body) ||
		(LINK.exec(body)?.[0] ?? "").trim() !== "" ||
		opensOwnClause(body, ",", false)
	)
		return text;
	return text.slice(run[0].length);
}

type Tail = "ok" | "joined" | "shape";

/**
 * td-fix O-1: what follows a free's own noun phrase. "ok": nothing, a scope (free-form only), a
 * person it is "with", a spoken yes, or a clause of its own (opened by a pronoun, a verb, a person
 * or "where", after an optional separator or "and / or / so / then"). "joined": another noun
 * ("and installation", ", then delivery", "with delivery") or a word that adds to the free.
 * "shape": anything else (the free cannot be tied to its subject).
 */
function freeTail(rest: string, freeForm: boolean, headless: boolean): Tail {
	if (ADDS_TO_FREE.test(rest)) return "joined";
	let text = rest;
	for (;;) {
		if (/^[\s.!?]*$/.test(text)) return "ok";
		if (/^\s*,?\s*with\b/i.test(text)) {
			const person = WITH_PERSON.exec(text.replace(/^\s*,/, ""));
			if (person === null) return "joined";
			text = text.replace(/^\s*,/, "").slice(person[0].length);
			continue;
		}
		if (freeForm && SCOPE_START.test(text)) {
			// td-fix r4 (N-1): the scope ends at a separator; a "with" in it must be a person.
			const body = text.replace(/^\s*,?\s*/, "");
			const end = indexFrom(body, SEPARATOR, 1);
			if (!withsArePeople(body.slice(0, end))) return "joined";
			text = afterAlternatives(body.slice(end));
			continue;
		}
		const link = LINK.exec(text)?.[0] ?? "";
		const clause = text.slice(link.length);
		const linked = link.trim() !== "";
		const filler = FILLER.exec(clause);
		if (linked && filler !== null) {
			text = clause.slice(filler[0].length);
			continue;
		}
		if (opensOwnClause(clause, link, headless)) {
			// td-fix r4 (N-4): the clause ends at a separator or coordinator; what follows it is
			// checked again ("A free estimate is available, and delivery." is joined).
			const end = indexFrom(clause, CLAUSE_END, 1);
			const own = clause.slice(0, end);
			if (CLAUSE_ADDS.test(own) || !withsArePeople(own)) return "joined";
			text = clause.slice(end);
			continue;
		}
		return linked ? "joined" : "shape";
	}
}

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

/** Where a free-form subject ends: links, verbs, pronouns and words that add another thing. */
const SUBJECT_STOP = new Set([
	...NOT_A_SUBJECT,
	...DIRECT_VERB,
	...PRONOUN_START,
	"by",
	"from",
	"then",
	"but",
	"nor",
	"plus",
	"where",
	"sure",
	"included",
	"including",
	"includes",
]);

type FreeAnalysis = { subject: string[]; joined: boolean };

/** What may stand alone before "<subject> is/are free" ("Yes, ...", "Of course, ..."), or nothing. */
const LEAD_FILLER =
	/^(?:|yes|yeah|yep|sure|absolutely|definitely|certainly|of\s+course|good\s+news|great(?:\s+question)?|okay|ok|well|so|oh)$/i;

/**
 * td-fix F-1 / O-1: the subject phrase a commercial "free" is about, in order, each word
 * singular, so a grant is tied to its subject ("estimate visit" granted by the business's
 * estimates fact never grants "free delivery"):
 * - "<subject> is/are free" (optionally "of charge"): the subject in its clause ("Yes, our
 *   estimates are free" -> estimate), then nothing or a clause of its own (freeTail);
 * - otherwise "free <subject>": the run of words after the free up to a link, verb or pronoun
 *   ("a free estimate visit" -> estimate visit; "a free on-site estimate" -> estimate), then
 *   nothing, one scope ("for your deck, fence or porch"), a person it is "with", or a clause of
 *   its own;
 * - none (empty) when neither form fits. `joined` when another noun is joined to the free's own
 *   phrase ("and installation", ", then delivery", "with delivery", "delivery too") or a word
 *   anywhere before it adds to it ("plus", "both", "included"): such a free is never passed.
 * A later clause with its own verb or pronoun, a coordinated verb, "with" a person, or a
 * coordination inside a scope is not a joined noun (O-1).
 */
function analyseFree(text: string, match: CommercialTermMatch): FreeAnalysis {
	const none = (joined: boolean): FreeAnalysis => ({ subject: [], joined });
	if (match.base_term !== "free") return none(false);
	const before = text.slice(0, match.start);
	if (ADDS_TO_FREE.test(before)) return none(true);
	const after = text.slice(match.end);
	const copula = COPULA_BEFORE.exec(before);
	if (copula !== null) {
		const head = before.slice(0, copula.index);
		// td-fix r4 (N-3, the list with no "and"): before "<subject> is/are free", only a spoken
		// yes may stand in its own part; an "and / or / with" anywhere before it is joined
		// ("Delivery and, of course, estimates are free.", "Delivery, estimates are all free.").
		const parts = head.split(/[,;:.!?]|\s-|-\s/);
		if (
			/\b(?:and|or|nor|with)\b/i.test(head) ||
			parts.slice(0, -1).some((part) => !LEAD_FILLER.test(part.trim()))
		)
			return none(true);
		const tail = freeTail(
			after.replace(/^\s+of\s+charge\b/i, ""),
			false,
			false,
		);
		if (tail !== "ok") return none(tail === "joined");
		return {
			subject: subjectPhrase(wordsOf(parts.at(-1) ?? "")),
			joined: false,
		};
	}
	const words: string[] = [];
	let at = 0;
	for (;;) {
		const token = /^\s+([a-z0-9'’]+(?:-[a-z0-9'’]+)*)/i.exec(after.slice(at));
		if (token === null) break;
		const word = (token[1] ?? "").toLowerCase().replace(/['’]/g, "");
		if (words.length === 0 && MODIFIER.has(word)) {
			at += token[0].length;
			continue;
		}
		if (SUBJECT_STOP.has(word)) break;
		words.push(word);
		at += token[0].length;
	}
	if (words.length === 0) return none(false);
	const headless = wordsOf(before).every((word) => NOT_A_SUBJECT.has(word));
	const tail = freeTail(after.slice(at), true, headless);
	if (tail !== "ok") return none(tail === "joined");
	return {
		subject: words.map((word) => singular(wordsOf(word).join(""))),
		joined: false,
	};
}

/** The subject phrase of a commercial "free" (analyseFree); empty when it cannot be tied. */
export function freeSubjects(
	text: string,
	match: CommercialTermMatch,
): string[] {
	return analyseFree(text, match).subject;
}

/**
 * td-fix O-1: true when another noun is joined to this "free"'s own noun phrase (analyseFree);
 * such a free is never passed by any grant.
 */
export function freeJoinsAnotherNoun(
	text: string,
	match: CommercialTermMatch,
): boolean {
	return analyseFree(text, match).joined;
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

/**
 * td-fix r4: one word in the form billable items are matched in: lower case, plural to singular
 * ("deliveries" -> delivery, "porches" -> porch, "permits" -> permit, "glass" stays).
 */
export function itemWord(word: string): string {
	const w = word.toLowerCase();
	if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
	if (/(?:ch|sh|x|zz)es$/.test(w)) return w.slice(0, -2);
	return singular(w);
}

/** `text` as item words (apostrophes dropped, split on anything else that is not a letter). */
export function itemWords(text: string): string[] {
	return wordsOf(text).map(itemWord);
}

/** The parts of a business file that name what a caller pays for (a structural view). */
export type BillableSource = {
	readonly business?: {
		readonly name?: string | undefined;
		readonly spoken_name?: string | undefined;
	};
	readonly topics: Readonly<Record<string, { readonly answer: string }>>;
	readonly pricing: {
		readonly fees: readonly { readonly id: string; readonly label: string }[];
	};
	readonly website?: {
		readonly services: readonly { readonly name: string }[];
	};
};

/** Topics that are not something a caller pays for (td-fix r4). */
const NOT_BILLED_TOPICS = new Set([
	"hours",
	"service_area",
	"payment_methods",
	"services",
]);
/** Words that open a list item in the services topic ("... builds decks", "sells cedar ..."). */
const SERVICES_LEAD = new Set([
	"we",
	"our",
	"they",
	"also",
	"both",
	"the",
	"a",
	"an",
	"build",
	"sell",
	"install",
	"offer",
	"provide",
	"supply",
	"repair",
	"make",
	"do",
	"doe",
	"carry",
	"stock",
	"design",
	"fix",
	"replace",
]);

const billableCache = new WeakMap<object, readonly string[]>();

/**
 * td-fix r4: the billable items a business file names, each as item words joined by a space,
 * computed once per file: every fee's id and label ("delivery", "delivery fee"), every topic id
 * except hours / service_area / payment_methods / services ("permits", "pickup", "warranty"), and
 * every product the services topic lists: a list item of two or more words once the business's
 * name and a leading verb are dropped ("sells cedar deck boards" -> cedar deck board). A one-word
 * item there, or a website service name ("Decks"), is a service, never billable: a service is
 * blocked only where it is joined to the free (freeJoinsAnotherNoun).
 */
export function billableItemsOf(source: BillableSource): readonly string[] {
	const cached = billableCache.get(source);
	if (cached !== undefined) return cached;
	const items = new Set<string>();
	const add = (text: string): void => {
		const words = itemWords(text);
		if (words.length > 0) items.add(words.join(" "));
	};
	for (const fee of source.pricing.fees) {
		add(fee.id.replace(/_/g, " "));
		add(fee.label);
	}
	for (const id of Object.keys(source.topics))
		if (!NOT_BILLED_TOPICS.has(id)) add(id.replace(/_/g, " "));
	const services = new Set(
		(source.website?.services ?? []).map((s) => itemWords(s.name).join(" ")),
	);
	const nameWords = new Set(
		itemWords(
			`${source.business?.name ?? ""} ${source.business?.spoken_name ?? ""}`,
		),
	);
	const listed = source.topics.services?.answer ?? "";
	for (const part of listed.split(/[,;:.!?()]|\band\b|\bor\b/i)) {
		const words = itemWords(part);
		let first = 0;
		while (
			first < words.length &&
			(nameWords.has(words[first] ?? "") ||
				SERVICES_LEAD.has(words[first] ?? ""))
		)
			first++;
		const item = words.slice(first);
		if (item.length >= 2 && !services.has(item.join(" ")))
			items.add(item.join(" "));
	}
	const result = [...items];
	billableCache.set(source, result);
	return result;
}
