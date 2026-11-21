import { isLastInText, type ScanContext } from "./scan_support.js";

/**
 * Positive evidence of what a token is, read from the words around it. Every renderer that
 * could read the same digits two ways asks here, and on doubt the token is left as written.
 * Each look is bounded (a few dozen characters), so a test costs a constant.
 */

const LOOK_BACK = 48;

/** The text just before `at`, at most `length` characters. */
export const textBefore = (ctx: ScanContext, at: number, length = LOOK_BACK) =>
	ctx.text.slice(Math.max(0, at - length), at);

/** Plurals that do not end in "s". */
const IRREGULAR_PLURALS = new Set([
	"people",
	"men",
	"women",
	"children",
	"feet",
	"teeth",
	"sheep",
	"fish",
	"staff",
	"personnel",
	"cattle",
]);
/** Common words ending in "s" that are not a plural noun after a number. */
const NOT_PLURAL = new Set([
	"does",
	"goes",
	"gets",
	"works",
	"means",
	"makes",
	"takes",
	"says",
	"needs",
	"rings",
	"runs",
	"comes",
	"looks",
	"seems",
	"sounds",
	"starts",
	"ends",
	"lets",
	"keeps",
	"helps",
	"puts",
	"sets",
	"shows",
	"gives",
	"lives",
	"stays",
	"costs",
	"calls",
	"texts",
	"always",
	"perhaps",
	"towards",
	"besides",
	"sometimes",
]);
const NEXT_WORD = /^ (\p{Ll}[\p{Ll}'’-]{2,24})(?![\p{L}\p{N}])/u;

/** True when a plural noun follows `end` after one space ("blocks", "people"). */
export function pluralNounAfter(text: string, end: number): boolean {
	const match = NEXT_WORD.exec(text.slice(end, end + 28));
	const word = match?.[1];
	if (word === undefined) return false;
	if (IRREGULAR_PLURALS.has(word)) return true;
	return (
		word.length >= 4 &&
		word.endsWith("s") &&
		!/(?:ss|us|is|['’]s)$/.test(word) &&
		!NOT_PLURAL.has(word)
	);
}

/** True when `at` starts a line: only spaces or tabs since the text's start or a line break. */
export function atLineStart(text: string, at: number): boolean {
	let index = at - 1;
	for (let steps = 0; index >= 0 && steps < 8; steps++, index--) {
		const char = text[index];
		if (char !== " " && char !== "\t") break;
	}
	return index < 0 || text[index] === "\n" || text[index] === "\r";
}

/**
 * SPR-28: "-5 nails" starting a line is a list dash, not a minus sign: a hyphen at the start
 * of a line before a number followed by a word. "-5" alone, or "−5" (the minus sign), stays a
 * minus.
 */
export const listDashAt = (
	ctx: ScanContext,
	at: number,
	end: number,
): boolean =>
	ctx.text[at] === "-" &&
	atLineStart(ctx.text, at) &&
	/^ \p{L}/u.test(ctx.text.slice(end, end + 2));

/** SPR-2: a word before a seven-digit number that says it is a phone number. */
const PHONE_WORD_BEFORE =
	/\b(?:call(?:s|ed|ing)?|phone[sd]?|telephone|tel|numbers?|text(?:s|ed|ing)?|fax(?:es|ed)?)\b\.?:?[^.!?;\n]{0,40}$/i;

export const phoneWordBefore = (ctx: ScanContext, at: number): boolean =>
	PHONE_WORD_BEFORE.test(textBefore(ctx, at, 56));

/** SPR-9: numbers that are always said digit by digit. */
export const EMERGENCY_NUMBERS: ReadonlySet<string> = new Set([
	"911",
	"119",
	"110",
	"999",
	"112",
	"811",
	"311",
]);

/** SPR-9: a word before a number that says it is an identifier, not a quantity. */
const IDENTIFIER_BEFORE =
	/\b(?:call|dial|press|code|pin|order|confirmation|reference|ticket|zip|postal|room|unit)\b(?:\s+(?:number|no\.|code|is|was))*\s*[:#]?\s*$/i;
/** ...and what may follow such an identifier (a counted noun after it makes it a quantity). */
const AFTER_IDENTIFIER =
	/^(?:[.,;:!?)\]]|\s+(?:and|or|now|please|then|to|for|at|if|when|before|after|instead|again|first|is|was|on|from|in|ready|today|tomorrow)(?![\p{L}\p{N}]))/u;

export function identifierAt(
	ctx: ScanContext,
	at: number,
	end: number,
): boolean {
	if (!IDENTIFIER_BEFORE.test(textBefore(ctx, at))) return false;
	return (
		isLastInText(ctx.text, end) ||
		AFTER_IDENTIFIER.test(ctx.text.slice(end, end + 12))
	);
}

/** Ruling 4: words after which a four-digit number from 1900 to 2099 is a year. */
const YEAR_WORD_BEFORE = /\b(?:since|in|of|from)\s$/i;

export const yearWordBefore = (ctx: ScanContext, at: number): boolean =>
	YEAR_WORD_BEFORE.test(textBefore(ctx, at, 8));
