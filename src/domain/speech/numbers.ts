import {
	EMERGENCY_NUMBERS,
	identifierAt,
	listDashAt,
	pluralNounAfter,
	yearWordBefore,
} from "./evidence.js";
import { unitAfter } from "./measurements.js";
import { currencyCodeAfter } from "./money.js";
import {
	cardinalWords,
	chunkSizes,
	digitWords,
	ordinalWords,
	splitBySizes,
	yearWords,
} from "./number_words.js";
import {
	endsClean,
	type Found,
	grouped,
	isMinus,
	isWordChar,
	own,
	type Renderer,
	type ScanContext,
	said,
	signAllowed,
	startsClean,
	untouched,
	WINDOW,
} from "./scan_support.js";

/**
 * Plain numbers: cardinals to the billions, decimals, percentages, ordinals, "#12", and
 * strings of digits that are not amounts, which are said digit by digit because that reading
 * is never wrong: a leading zero, seven or more digits written with no separators, an
 * emergency number (911, 999, 112 ...), and an identifier after call, dial, press, code, PIN,
 * order, confirmation, reference, ticket, zip, postal, room or unit (SPR-9).
 */

const NUMBER = /^(\d{1,3}(?:,\d{3}){1,3}|\d{1,12})(?:\.(\d{1,6}))?( ?%)?/;
const RANGE = /^(\d{1,6})-(\d{1,6})(?= \p{L})/u;
/** Seven digits written like a local phone number ("555-0142", "500-1000"). */
const PHONE_SHAPE = /^\d{3}-\d{4}$/;
const ORDINAL = /^(\d{1,4})(st|nd|rd|th)(?![\p{L}\p{N}])/iu;
const HASH_NUMBER = /^#(\d{1,12})(?![\p{L}\p{N}])/u;
/** Unseparated digit runs at least this long are identifiers (phone, order, account numbers). */
const DIGIT_STRING_FROM = 7;

export const digitStyle = (ctx: ScanContext) => ({
	zeroWord: ctx.options.zeroWord,
	repeatedDigits: ctx.options.repeatedDigits,
});

/** The group sizes for a digit string with no written grouping. */
export function sizesFor(ctx: ScanContext, length: number): readonly number[] {
	return own(ctx.options.phoneGrouping, String(length)) ?? chunkSizes(length);
}

/**
 * Digits said one by one, grouped like a phone number; an identifier shorter than seven digits
 * ("code 123456") is one group.
 */
function digitString(
	ctx: ScanContext,
	end: number,
	digits: string,
	identifier = false,
): Found {
	const sizes =
		identifier && digits.length < DIGIT_STRING_FROM
			? [digits.length]
			: sizesFor(ctx, digits.length);
	return {
		kind: "digits",
		end,
		pieces: grouped(digitGroups(ctx, splitBySizes(digits, sizes))),
	};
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
	if (negative && listDashAt(ctx, at, end)) return undefined;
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
		return digitString(ctx, end, whole);
	}
	if (plain && whole.length >= DIGIT_STRING_FROM)
		return digitString(ctx, end, whole);
	if (plain && (EMERGENCY_NUMBERS.has(whole) || identifierAt(ctx, at, end)))
		return digitString(ctx, end, whole, true);
	if (plain && isYear(ctx, at, end, whole))
		return said("number", end, yearWords(Number(whole)));
	let spoken = cardinalWords(Number(whole), ctx.options.hundredsAnd);
	if (decimals !== undefined) spoken += ` point ${digitWords(decimals)}`;
	if (percent !== undefined) spoken += " percent";
	return said("number", end, negative ? `minus ${spoken}` : spoken);
};

/** Ruling 4: a four-digit number from 1900 to 2099 said as a year, on evidence or by option. */
function isYear(
	ctx: ScanContext,
	at: number,
	end: number,
	whole: string,
): boolean {
	if (whole.length !== 4) return false;
	const value = Number(whole);
	if (value < 1900 || value > 2099) return false;
	if (pluralNounAfter(ctx.text, end)) return false;
	return ctx.options.bareYears === "year" || yearWordBefore(ctx, at);
}

/** SPR-2: after a hyphenated pair, a unit, a currency code or a plural noun shows a range. */
export function rangeEvidenceAfter(ctx: ScanContext, end: number): boolean {
	return (
		unitAfter(ctx, end, ctx.text.slice(end, end + WINDOW)) !== undefined ||
		currencyCodeAfter(ctx, end) !== undefined ||
		pluralNounAfter(ctx.text, end)
	);
}

/**
 * "10-15 minutes", "2-3 weeks", "10-15 ft", "150-2000 TTD": two whole numbers joined by a
 * hyphen are a range only when the second is the larger and a word follows ("21-14" is not).
 * Written like a local phone number ("500-1000"), the word must be a unit, a currency code or
 * a plural noun (SPR-2).
 */
export const numberRangeAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = RANGE.exec(window);
	if (match === null) return undefined;
	const [whole, low = "", high = ""] = match;
	if ((low.length > 1 && low.startsWith("0")) || high.startsWith("0"))
		return undefined;
	if (Number(low) >= Number(high)) return undefined;
	const end = at + whole.length;
	const and = ctx.options.hundredsAnd;
	const spoken = `${cardinalWords(Number(low), and)} to ${cardinalWords(Number(high), and)}`;
	const unit = unitAfter(ctx, end, window.slice(whole.length));
	if (unit !== undefined)
		return said("measurement", unit.end, `${spoken} ${unit.words}`);
	const currency = currencyCodeAfter(ctx, end);
	if (currency !== undefined)
		return currency.name === undefined
			? said("number", end, spoken)
			: said("number", currency.end, `${spoken} ${currency.name}`);
	if (PHONE_SHAPE.test(whole) && !pluralNounAfter(ctx.text, end))
		return undefined;
	return said("number", end, spoken);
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

/** "#12" is "number twelve"; "#48213" and "Order #1234" are said digit by digit. */
export const hashNumberAt: Renderer = (ctx, at, window) => {
	if (isWordChar(ctx.text[at - 1])) return undefined;
	const match = HASH_NUMBER.exec(window);
	if (match === null) return undefined;
	const digits = match[1] ?? "";
	const end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const value =
		digits.startsWith("0") ||
		digits.length > 4 ||
		EMERGENCY_NUMBERS.has(digits) ||
		identifierAt(ctx, at, end)
			? digitWords(digits, digitStyle(ctx))
			: cardinalWords(Number(digits), ctx.options.hundredsAnd);
	return said("number", end, `number ${value}`);
};
