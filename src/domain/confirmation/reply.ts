/**
 * K-04 reply check: deciding from a caller's reply to a read-back whether they
 * agreed. Plain answers are matched by a short fixed list; anything else goes to
 * the reply judge, whose "agreed" is distrusted when it may carry a correction.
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

/** Whole words that make a judged "agreed" doubtful. */
export const HEDGE_WORDS: readonly string[] = [
	"but",
	"not",
	"except",
	"actually",
	"wait",
	"instead",
	"no",
	"isnt",
	"cant",
	"cannot",
	"dont",
	"doesnt",
	"wasnt",
	"wrong",
	"mean",
	"meant",
	"other",
	"though",
	"rather",
	"change",
	"different",
	"sorry",
	"make",
];

/** A judged "agreed" longer than this many words is hedged. */
export const MAX_AGREED_WORDS = 12;

/** Whole words that may carry a number (a correction of a detail). */
export const NUMBER_WORDS: readonly string[] = [
	"zero",
	"oh",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
	"ten",
	"eleven",
	"twelve",
	"thirteen",
	"fourteen",
	"fifteen",
	"sixteen",
	"seventeen",
	"eighteen",
	"nineteen",
	"twenty",
	"hundred",
	"thousand",
	"thirty",
	"forty",
	"fifty",
	"sixty",
	"seventy",
	"eighty",
	"ninety",
	"million",
	"first",
	"second",
	"third",
	"fourth",
	"fifth",
	"sixth",
	"seventh",
	"eighth",
	"ninth",
	"tenth",
	"half",
	"quarter",
	"double",
	"triple",
];

/** Whole words that may carry a day or a time (a correction of a detail). */
export const TIME_WORDS: readonly string[] = [
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
	"sunday",
	"today",
	"tomorrow",
	"tonight",
	"noon",
	"midnight",
	"morning",
	"afternoon",
	"evening",
	"am",
	"pm",
	"oclock",
];

/** Leading words removed, repeatedly, before matching. */
const FILLERS: ReadonlySet<string> = new Set(["um", "uh", "er", "oh", "well"]);
const DOUBTFUL_WORDS: ReadonlySet<string> = new Set([
	...HEDGE_WORDS,
	...NUMBER_WORDS,
	...TIME_WORDS,
]);
const AGREED_SET: ReadonlySet<string> = new Set(PLAIN_AGREED);
const DECLINED_SET: ReadonlySet<string> = new Set(PLAIN_DECLINED);
const VERDICT_SET: ReadonlySet<string> = new Set(REPLY_VERDICTS);

/** ' and U+2019 (right single quotation mark, the transcriber's apostrophe). */
const APOSTROPHES = /['’]/g;
const NOT_ALPHANUMERIC = /[^\p{L}\p{N}]+/gu;
const ANY_NUMBER_CHAR = /\p{N}/u;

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
 * A judged "agreed" that may carry a correction, and so counts as unclear: a "?"
 * anywhere (after NFKC), a digit, a hedge, number or time word (whole words of
 * normalizeReply's output, so a leading filler "oh" is already removed), or more
 * than MAX_AGREED_WORDS words.
 */
export function isHedgedAgreement(text: string): boolean {
	if (hasQuestionMark(text)) return true;
	const normalised = normalizeReply(text);
	if (ANY_NUMBER_CHAR.test(normalised)) return true;
	const list = words(normalised);
	if (list.length > MAX_AGREED_WORDS) return true;
	return list.some((word) => DOUBTFUL_WORDS.has(word));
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
