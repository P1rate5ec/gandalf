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

/** "estimates" and "estimate" are one subject; "glass" stays "glass". */
function singular(word: string): string {
	return word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
		? word.slice(0, -1)
		: word;
}

/**
 * td-fix F-1: what a commercial "free" is about, so a grant is tied to its subject ("free
 * estimate" granted by the business's estimates fact never grants "free delivery"):
 * - "<subject> is/are free": every word of the subject in its clause, determiners dropped
 *   ("Yes, our estimates are free" -> estimate; "Delivery and estimates are free" ->
 *   delivery, estimate), each singular;
 * - otherwise "free <word>": that next word ("a free estimate visit" -> estimate);
 * - none when neither applies or the free reaches further ("... and so is delivery"); the
 *   term can then only pass by an exact grant.
 */
export function freeSubjects(
	text: string,
	match: CommercialTermMatch,
): string[] {
	if (match.base_term !== "free") return [];
	// "The visit is free and so is delivery": the free reaches past what can be told.
	if (/\b(?:so|as|nor)\s+(?:is|are|does|do)\b/i.test(text.slice(match.end)))
		return [];
	const before = text.slice(0, match.start);
	const copula = COPULA_BEFORE.exec(before);
	if (copula !== null) {
		const clause = before
			.slice(0, copula.index)
			.split(/[,;:.!?]/)
			.at(-1);
		return (clause ?? "")
			.toLowerCase()
			.split(/[^a-z0-9]+/)
			.filter((word) => word !== "" && !NOT_A_SUBJECT.has(word))
			.map(singular);
	}
	const next = wordAfterPosition(text, match.end);
	return next !== "" && !NOT_A_SUBJECT.has(next) ? [singular(next)] : [];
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
