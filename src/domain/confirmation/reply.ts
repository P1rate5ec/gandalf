/**
 * K-04 reply check: deciding from a caller's reply to a read-back whether they
 * agreed. Plain answers are matched by a short fixed list; anything else goes to
 * the reply judge, whose "agreed" stands only when the reply is made of plain
 * agreement words (an allow-list); anything else is re-asked.
 *
 * Every doubtful case leans to "not plain" and "hedged": a wrongly judged
 * "agreed" commits something the caller did not agree to, while a wrongly hedged
 * reply costs one re-ask. Pure functions; no vendor SDK, no adapter.
 */

export const REPLY_VERDICTS = [
	"agreed",
	"declined",
	"changed",
	"unclear",
] as const;
export type ReplyVerdict = (typeof REPLY_VERDICTS)[number];

/** Whole normalised replies that plainly agree. */
export const PLAIN_AGREED: readonly string[] = [
	"yes",
	"yeah",
	"yep",
	"yup",
	"yes please",
	"yes correct",
	"yes thats right",
	"yes thats correct",
	"thats right",
	"thats correct",
	"correct",
	"go ahead",
	"yes go ahead",
];

/** Whole normalised replies that plainly decline. */
export const PLAIN_DECLINED: readonly string[] = [
	"no",
	"nope",
	"no thanks",
	"no thank you",
	"thats wrong",
	"thats not right",
	"thats not correct",
	"not right",
	"incorrect",
	"no thats wrong",
	"no thats not right",
];

/** A judged "agreed" longer than this many words is hedged. */
export const MAX_AGREED_WORDS = 12;

/**
 * The only words a judged "agreed" may contain (K-04 allow-list, amended after
 * review). Any other word (a day, a time, a number, a name, a place, a letter, a
 * condition, a doubt) makes the agreement hedged; some words also depend on the
 * next word (see ONLY_BEFORE and HEDGED_BEFORE). Left out on purpose: "oh" (can
 * mean zero), "a" (can be a recognised letter), "pretty" ("pretty much" is a
 * doubt), "im" ("I'm good" is a refusal), and the fillers "um", "uh", "er",
 * "well" (a leading one is stripped by normalizeReply; inside a reply "uh uh" is a
 * negation and "well" marks a reservation). 63 words.
 */
export const AGREEMENT_WORDS: readonly string[] = [
	"yes",
	"yeah",
	"yep",
	"yup",
	"ok",
	"okay",
	"sure",
	"alright",
	"right",
	"correct",
	"exactly",
	"absolutely",
	"definitely",
	"certainly",
	"indeed",
	"totally",
	"perfect",
	"great",
	"good",
	"fine",
	"excellent",
	"wonderful",
	"lovely",
	"really",
	"quite",
	"very",
	"much",
	"so",
	"thats",
	"that",
	"this",
	"it",
	"its",
	"is",
	"all",
	"sounds",
	"looks",
	"works",
	"to",
	"me",
	"for",
	"us",
	"with",
	"and",
	"of",
	"course",
	"then",
	"please",
	"thanks",
	"thank",
	"you",
	"sir",
	"maam",
	"go",
	"ahead",
	"book",
	"do",
	"send",
	"got",
	"lets",
	"happy",
	"agree",
	"agreed",
];

/** Leading words removed, repeatedly, before matching. */
const FILLERS: ReadonlySet<string> = new Set(["um", "uh", "er", "oh", "well"]);
const AGREEMENT_SET: ReadonlySet<string> = new Set(AGREEMENT_WORDS);

/*
 * Positional rules (whole normalised words; "next" is the very next word, and a
 * word at the end of the reply has none).
 *
 * ONLY_BEFORE: the word is accepted only directly before one of these; anywhere
 * else the reply is hedged. "to" and "for" (a recogniser can write them for "two"
 * and "four"); "i", which is not in AGREEMENT_WORDS and is accepted only here.
 *
 * HEDGED_BEFORE: a list word that hedges the reply when directly followed by one
 * of these: "correct that" (the verb), "is that" / "is it" and "do you" (a
 * question whose "?" the recogniser dropped).
 */
const ONLY_BEFORE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
	["to", new Set(["me", "us", "you"])],
	["for", new Set(["me", "us", "you"])],
	["i", new Set(["agree", "agreed"])],
]);
const HEDGED_BEFORE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
	["correct", new Set(["that", "this", "it", "me", "us", "you"])],
	["is", new Set(["that", "this", "it"])],
	["do", new Set(["you"])],
]);
const AGREED_SET: ReadonlySet<string> = new Set(PLAIN_AGREED);
const DECLINED_SET: ReadonlySet<string> = new Set(PLAIN_DECLINED);
const VERDICT_SET: ReadonlySet<string> = new Set(REPLY_VERDICTS);

/** ' and U+2019 (right single quotation mark, the transcriber's apostrophe). */
const APOSTROPHES = /['’]/g;
const NOT_ALPHANUMERIC = /[^\p{L}\p{N}]+/gu;

function words(normalised: string): string[] {
	return normalised === "" ? [] : normalised.split(" ");
}

/** A "?" anywhere after NFKC (the fullwidth form included). */
function hasQuestionMark(text: string): boolean {
	return text.normalize("NFKC").includes("?");
}

/**
 * NFKC, lower case, apostrophes removed, other non-alphanumerics to spaces,
 * collapsed and trimmed, leading um/uh/er/oh/well removed (repeatedly).
 */
export function normalizeReply(text: string): string {
	const all = text
		.normalize("NFKC")
		.toLowerCase()
		.replace(APOSTROPHES, "")
		.replace(NOT_ALPHANUMERIC, " ")
		.trim();
	const list = words(all);
	let start = 0;
	while (start < list.length && FILLERS.has(list[start] ?? "")) start += 1;
	return list.slice(start).join(" ");
}

/**
 * "agreed" or "declined" only when the whole normalised reply is one entry of a
 * plain list; otherwise undefined (the judge decides). A reply containing "?"
 * anywhere (after NFKC) is never plain.
 */
export function classifyPlainReply(text: string): ReplyVerdict | undefined {
	if (hasQuestionMark(text)) return undefined;
	const normalised = normalizeReply(text);
	if (AGREED_SET.has(normalised)) return "agreed";
	if (DECLINED_SET.has(normalised)) return "declined";
	return undefined;
}

/**
 * A judged "agreed" that may carry a correction, a condition or doubt, and so
 * counts as unclear. It is NOT hedged only when all hold: no "?" anywhere after
 * NFKC; normalizeReply's output is not empty; it has at most MAX_AGREED_WORDS
 * words; every word is in AGREEMENT_WORDS or accepted by ONLY_BEFORE in its
 * place; no word is hedged by HEDGED_BEFORE. Whole words only.
 */
export function isHedgedAgreement(text: string): boolean {
	if (hasQuestionMark(text)) return true;
	const list = words(normalizeReply(text));
	if (list.length === 0 || list.length > MAX_AGREED_WORDS) return true;
	return list.some((word, index) => {
		const next = list[index + 1] ?? "";
		const onlyBefore = ONLY_BEFORE.get(word);
		if (onlyBefore !== undefined) return !onlyBefore.has(next);
		if (!AGREEMENT_SET.has(word)) return true;
		return HEDGED_BEFORE.get(word)?.has(next) ?? false;
	});
}

/**
 * The judge's answer: trimmed, lower case, one trailing "." or "!" removed; it
 * must then be exactly one of the four verdicts, or the answer is undefined.
 */
export function parseReplyVerdict(answer: string): ReplyVerdict | undefined {
	let word = answer.trim().toLowerCase();
	if (word.endsWith(".") || word.endsWith("!")) word = word.slice(0, -1);
	return VERDICT_SET.has(word) ? (word as ReplyVerdict) : undefined;
}

/** No confidence reported is not low; NaN or anything under the threshold is. */
export function isLowConfidence(
	confidence: number | undefined,
	threshold: number,
): boolean {
	if (confidence === undefined) return false;
	if (Number.isNaN(confidence)) return true;
	return confidence < threshold;
}

export type ReplyStep =
	| { kind: "commit" }
	| { kind: "close"; status: "declined" | "superseded" }
	| { kind: "keep"; then: "reask" | "keypad" };

/** The one place a `keep` step is built. */
function keep(then: "reask" | "keypad"): ReplyStep {
	return { kind: "keep", then };
}

/**
 * What to do with a verdict. A failed judgement asks for the keypad whatever the
 * verdict; an unclear one re-asks until this one reaches the limit.
 */
export function stepForReply(
	verdict: ReplyVerdict,
	ctx: { unclear_so_far: number; unclear_limit: number; failed: boolean },
): ReplyStep {
	if (ctx.failed) return keep("keypad");
	switch (verdict) {
		case "agreed":
			return { kind: "commit" };
		case "declined":
			return { kind: "close", status: "declined" };
		case "changed":
			return { kind: "close", status: "superseded" };
		case "unclear":
			return keep(
				ctx.unclear_so_far + 1 >= ctx.unclear_limit ? "keypad" : "reask",
			);
	}
	// Fail closed on anything outside the four at run time.
	return keep("keypad");
}
