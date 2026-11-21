import { unitAfter } from "./measurements.js";
import {
	cardinalWords,
	chunkSizes,
	digitWords,
	ordinalWords,
	splitBySizes,
} from "./number_words.js";
import {
	endsClean,
	grouped,
	isMinus,
	isWordChar,
	type Renderer,
	type ScanContext,
	said,
	signAllowed,
	startsClean,
	untouched,
} from "./scan_support.js";

/**
 * Plain numbers: cardinals to the billions, decimals, percentages, ordinals, "#12", and
 * strings of digits that are not amounts (a leading zero, or seven or more digits written
 * with no separators), which are said digit by digit because that reading is never wrong.
 */

const NUMBER = /^(\d{1,3}(?:,\d{3}){1,3}|\d{1,12})(?:\.(\d{1,6}))?(%)?/;
const RANGE = /^(\d{1,6})-(\d{1,6})(?= \p{L})/u;
const ORDINAL = /^(\d{1,4})(st|nd|rd|th)(?![\p{L}\p{N}])/iu;
const HASH_NUMBER = /^#(\d{1,6})(?![\p{L}\p{N}])/u;
/** Unseparated digit runs at least this long are identifiers (phone, order, account numbers). */
const DIGIT_STRING_FROM = 7;

export const digitStyle = (ctx: ScanContext) => ({
	zeroWord: ctx.options.zeroWord,
	repeatedDigits: ctx.options.repeatedDigits,
});

/** The group sizes for a digit string with no written grouping. */
export function sizesFor(ctx: ScanContext, length: number): readonly number[] {
	return ctx.options.phoneGrouping[String(length)] ?? chunkSizes(length);
}

/** Digit groups in words. */
export function digitGroups(
	ctx: ScanContext,
	groups: readonly string[],
): string[] {
	return groups.map((group) => digitWords(group, digitStyle(ctx)));
}

/** "12,345", "3.5", "8.25%", "-5", "007", "8765550142". */
export const numberAt: Renderer = (ctx, at, window) => {
	let cursor = 0;
	let negative = false;
	if (isMinus(window[0])) {
		if (!signAllowed(ctx.text, at)) return undefined;
		negative = true;
		cursor = 1;
	} else if (!startsClean(ctx.text, at)) return undefined;
	const match = NUMBER.exec(window.slice(cursor));
	if (match === null) return undefined;
	const end = at + cursor + match[0].length;
	const [, wholeRaw = "", decimals, percent] = match;
	const next = ctx.text[end];
	// A straight quote after a digit may be feet or inches or a closing quote: not decided here.
	// (A number wholly inside a pair of quotes is just a quoted number.)
	if ((next === "'" || next === '"') && ctx.text[at - 1] !== next)
		return negative
			? undefined
			: untouched(
					ctx,
					at,
					end,
					"left_alone",
					"a number before a straight quote may be feet, inches or the end of a quotation",
				);
	if (percent === undefined ? !endsClean(ctx.text, end) : isWordChar(next))
		return undefined;
	const hasSeparators = wholeRaw.includes(",");
	const whole = wholeRaw.replaceAll(",", "");
	const plain =
		!negative &&
		!hasSeparators &&
		decimals === undefined &&
		percent === undefined;
	if (whole.length > 1 && whole.startsWith("0")) {
		if (!plain) return undefined;
		return {
			kind: "digits",
			end,
			pieces: grouped(
				digitGroups(ctx, splitBySizes(whole, sizesFor(ctx, whole.length))),
			),
		};
	}
	if (plain && whole.length >= DIGIT_STRING_FROM)
		return {
			kind: "digits",
			end,
			pieces: grouped(
				digitGroups(ctx, splitBySizes(whole, sizesFor(ctx, whole.length))),
			),
		};
	let spoken = cardinalWords(Number(whole), ctx.options.hundredsAnd);
	if (decimals !== undefined) spoken += ` point ${digitWords(decimals)}`;
	if (percent !== undefined) spoken += " percent";
	return said("number", end, negative ? `minus ${spoken}` : spoken);
};

/**
 * "10-15 minutes", "2-3 weeks", "10-15 ft": two whole numbers joined by a hyphen are a range
 * only when the second is the larger and a word follows ("21-14" and "555-0142" are not).
 */
export const numberRangeAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = RANGE.exec(window);
	if (match === null) return undefined;
	const [whole, low = "", high = ""] = match;
	if ((low.length > 1 && low.startsWith("0")) || high.startsWith("0"))
		return undefined;
	if (Number(low) >= Number(high)) return undefined;
	const and = ctx.options.hundredsAnd;
	const spoken = `${cardinalWords(Number(low), and)} to ${cardinalWords(Number(high), and)}`;
	const unit = unitAfter(ctx, at + whole.length, window.slice(whole.length));
	return unit === undefined
		? said("number", at + whole.length, spoken)
		: said("measurement", unit.end, `${spoken} ${unit.words}`);
};

function suffixFor(value: number): string {
	const lastTwo = value % 100;
	if (lastTwo >= 11 && lastTwo <= 13) return "th";
	return ["th", "st", "nd", "rd"][value % 10] ?? "th";
}

/** "3rd", "21st", "112th". A wrong suffix ("2th") is not an ordinal. */
export const ordinalAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = ORDINAL.exec(window);
	if (match === null) return undefined;
	const digits = match[1] ?? "";
	const value = Number(digits);
	if (digits.startsWith("0") || value === 0) return undefined;
	if ((match[2] ?? "").toLowerCase() !== suffixFor(value)) return undefined;
	return said(
		"number",
		at + match[0].length,
		ordinalWords(value, ctx.options.hundredsAnd),
	);
};

/** "#12" is "number twelve". */
export const hashNumberAt: Renderer = (ctx, at, window) => {
	if (isWordChar(ctx.text[at - 1])) return undefined;
	const match = HASH_NUMBER.exec(window);
	if (match === null) return undefined;
	const digits = match[1] ?? "";
	const end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const value =
		digits.startsWith("0") || digits.length > 4
			? digitWords(digits, digitStyle(ctx))
			: cardinalWords(Number(digits), ctx.options.hundredsAnd);
	return said("number", end, `number ${value}`);
};
