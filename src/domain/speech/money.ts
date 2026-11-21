import { listDashAt } from "./evidence.js";
import { cardinalWords, digitWords } from "./number_words.js";
import type { CurrencySpeech } from "./options.js";
import {
	endsClean,
	type Found,
	isAsciiDigit,
	isMinus,
	isWordChar,
	own,
	type Renderer,
	type ScanContext,
	said,
	signAllowed,
	startsClean,
	untouched,
} from "./scan_support.js";

/**
 * Money: an amount with a currency symbol or ISO code before or after it. The amount is read
 * as two whole numbers (main unit and decimals), never through a binary fraction. What a
 * currency is called, and which currency a symbol means, comes only from options; an amount
 * whose currency has no configured spoken name is left as written with a note.
 *
 * Left as written, with a note: a magnitude word or letter that is not said ("$5 grand",
 * "$20k"), a range of amounts with one magnitude word ("$1-2 million"), and more decimals than
 * the currency has ("$5.000" may be five thousand).
 */

const AMOUNT = /^(\d{1,3}(?:,\d{3}){1,3}|\d{1,12})(?:\.(\d{1,4}))?/;
/** Symbols recognised as money even when options do not say which currency they mean. */
const BARE_SYMBOLS = "$€£¥₹";
const LETTERED_SYMBOL = /^[A-Za-z]{1,3}[$€£¥₹]/;
/**
 * SPR-4: a symbol that many currencies share. Said as options give it, with a note that the
 * currency came from configuration and not from the text.
 */
const SHARED_SYMBOL = "$";
const LINE_BREAK_BEFORE = /[\n\r][ \t]*$/;
/**
 * ISO 4217 codes recognised next to an amount without being configured (the Caribbean and the
 * large currencies). Such a code is known to be a currency; it is said only when configured.
 */
const RECOGNISED_CODES = new Set(
	"USD CAD EUR GBP TTD JMD BBD XCD BSD BZD GYD KYD HTG DOP SRD AWG AUD NZD MXN JPY CNY INR CHF".split(
		" ",
	),
);
/** A code written after an amount: "$5.00 TTD", "150-2000 TTD". */
const CODE_AFTER = /^ ([A-Z]{3})(?![\p{L}\p{N}])/u;
/** SPR-1: magnitude words said inside the amount: "$1.5 million" is "one point five million dollars". */
const MAGNITUDE =
	/^((?: (?:hundred|thousand|million|billion|trillion)){1,3})(?![\p{L}\p{N}])/iu;
const MAGNITUDE_ANY =
	"hundred|thousand|million|billion|trillion|hundreds|thousands|millions|billions|trillions|grand|k|m|b|bn|mn|mm|mil|mill|bil|tril|lakhs?|crores?";
/** ...and those not said: "$5 grand", "$20k", "$3 mil". */
const MAGNITUDE_LEFT =
	/^ ?(?:grand|k|m|b|bn|mn|mm|mil|mill|bil|tril|hundreds|thousands|millions|billions|trillions|lakhs?|crores?)(?![\p{L}\p{N}])/iu;
/** "$1-2 million", "$1-$2 million", "$5 to $10 million": the magnitude may belong to both ends. */
const RANGE_WITH_MAGNITUDE = new RegExp(
	`^ ?(?:[-–—]|(?:to|and|or|through|thru)(?![\\p{L}\\p{N}])) ?(?:\\S{1,4} ?)?\\d[\\d,.]{0,20} ?(?:${MAGNITUDE_ANY})(?![\\p{L}\\p{N}])`,
	"iu",
);

const isConfigured = (ctx: ScanContext, code: string): boolean =>
	own(ctx.options.currencies, code) !== undefined;
const isKnownCode = (ctx: ScanContext, code: string): boolean =>
	RECOGNISED_CODES.has(code) || isConfigured(ctx, code);

interface Designator {
	readonly length: number;
	/** The currency, or undefined for a symbol options do not resolve. */
	readonly code: string | undefined;
	readonly isCode: boolean;
	/** The currency was read from a shared symbol through options (SPR-4). */
	readonly shared: boolean;
}

function designatorAt(
	ctx: ScanContext,
	window: string,
	at: number,
): Designator | undefined {
	for (const symbol of ctx.symbols) {
		if (window.startsWith(symbol, at))
			return {
				length: symbol.length,
				code: own(ctx.options.currencySymbols, symbol),
				isCode: false,
				shared: symbol === SHARED_SYMBOL,
			};
	}
	const first = window[at];
	if (first !== undefined && BARE_SYMBOLS.includes(first))
		return { length: 1, code: undefined, isCode: false, shared: false };
	// "US$", "J$": a lettered symbol that options do not list is unresolved as a whole.
	const lettered = LETTERED_SYMBOL.exec(window.slice(at, at + 4));
	if (lettered !== null)
		return {
			length: lettered[0].length,
			code: undefined,
			isCode: false,
			shared: false,
		};
	const code = window.slice(at, at + 3);
	if (
		/^[A-Z]{3}$/.test(code) &&
		isKnownCode(ctx, code) &&
		!/\p{L}/u.test(window[at + 3] ?? "")
	)
		return { length: 3, code, isCode: true, shared: false };
	return undefined;
}

/** A currency code written after `end`: where it ends, and its plural name when configured. */
export function currencyCodeAfter(
	ctx: ScanContext,
	end: number,
): { end: number; name: string | undefined } | undefined {
	const match = CODE_AFTER.exec(ctx.text.slice(end, end + 5));
	const code = match?.[1];
	if (match === null || code === undefined || !isKnownCode(ctx, code))
		return undefined;
	const currency = own(ctx.options.currencies, code);
	return { end: end + match[0].length, name: currency?.major.other };
}

const plural = (
	noun: { readonly one: string; readonly other: string },
	count: number,
) => (count === 1 ? noun.one : noun.other);

/** The words for an amount, or undefined when the digits are not a well-formed amount. */
function amountWords(
	ctx: ScanContext,
	negative: boolean,
	wholeRaw: string,
	decimals: string | undefined,
	currency: CurrencySpeech,
	magnitude: string,
): string | undefined {
	const wholeDigits = wholeRaw.replaceAll(",", "");
	if (wholeDigits.length > 1 && wholeDigits.startsWith("0")) return undefined;
	const and = ctx.options.hundredsAnd;
	const whole = Number(wholeDigits);
	const noDecimals = decimals === undefined || /^0+$/.test(decimals);
	let spoken: string;
	if (magnitude !== "") {
		const point =
			decimals === undefined ? "" : ` point ${digitWords(decimals)}`;
		spoken = `${cardinalWords(whole, and)}${point} ${magnitude} ${currency.major.other}`;
	} else if (noDecimals) {
		spoken = `${cardinalWords(whole, and)} ${plural(currency.major, whole)}`;
	} else if (currency.minor !== undefined && currency.minorDigits > 0) {
		const minor = Number(decimals.padEnd(currency.minorDigits, "0"));
		const minorWords = `${cardinalWords(minor, and)} ${plural(currency.minor, minor)}`;
		spoken =
			whole === 0
				? minorWords
				: `${cardinalWords(whole, and)} ${plural(currency.major, whole)} and ${minorWords}`;
	} else {
		// No minor unit to name: say the decimals as written, digit by digit.
		spoken = `${cardinalWords(whole, and)} point ${digitWords(decimals)} ${plural(currency.major, 2)}`;
	}
	const isZero = whole === 0 && noDecimals;
	return negative && !isZero ? `minus ${spoken}` : spoken;
}

function finish(
	ctx: ScanContext,
	at: number,
	end: number,
	negative: boolean,
	amount: RegExpExecArray,
	designator: Designator,
	magnitude: string,
): Found | undefined {
	if (designator.code === undefined)
		return untouched(
			ctx,
			at,
			end,
			"currency_symbol_unresolved",
			"options do not say which currency this symbol means",
		);
	const currency = own(ctx.options.currencies, designator.code);
	if (currency === undefined)
		return untouched(
			ctx,
			at,
			end,
			"currency_name_missing",
			`no spoken name is configured for ${designator.code}`,
		);
	const decimals = amount[2];
	// SPR-12: "$5.000" may be five thousand; more decimals than the currency has is not read.
	if (
		magnitude === "" &&
		decimals !== undefined &&
		decimals.length > currency.minorDigits
	)
		return untouched(
			ctx,
			at,
			end,
			"left_alone",
			`more decimals than ${designator.code} has`,
		);
	const spoken = amountWords(
		ctx,
		negative,
		amount[1] ?? "",
		decimals,
		currency,
		magnitude,
	);
	if (spoken === undefined) return undefined;
	const found = said("money", end, spoken);
	return designator.shared
		? {
				...found,
				notes: [
					{
						kind: "currency_assumed",
						detail: `"$" was said as ${designator.code} from options; the text did not name the currency`,
					},
				],
			}
		: found;
}

/** Amount first, then the symbol or code: "1,249.50 EUR", "20 €". */
function amountFirst(
	ctx: ScanContext,
	at: number,
	window: string,
	cursor: number,
	negative: boolean,
): Found | undefined {
	if (!negative && !startsClean(ctx.text, at)) return undefined;
	const amount = AMOUNT.exec(window.slice(cursor));
	if (amount === null) return undefined;
	let after = cursor + amount[0].length;
	if (window[after] === " ") after++;
	const designator = designatorAt(ctx, window, after);
	if (designator === undefined) return undefined;
	const end = at + after + designator.length;
	if (isWordChar(ctx.text[end])) return undefined;
	if (designator.isCode) {
		const code = designator.code ?? "";
		// SPR-14: three capitals after a number are money only for a configured currency. With
		// decimals it is an amount whose currency has no name here; a whole number may be a
		// count of something ("12 AWG wire").
		if (!isConfigured(ctx, code))
			return amount[2] === undefined
				? undefined
				: untouched(
						ctx,
						at,
						end,
						"currency_name_missing",
						`no spoken name is configured for ${code}`,
					);
		// "3 CAD drawings": a whole number, a code, then a word is not evidence of an amount.
		if (
			amount[2] === undefined &&
			/^ \p{L}/u.test(ctx.text.slice(end, end + 2))
		)
			return undefined;
	}
	return finish(ctx, at, end, negative, amount, designator, "");
}

/** The symbol or code first: "$1,249.50", "TT$100", "EUR 20", "USD $5", "$1.5 million". */
function designatorFirst(
	ctx: ScanContext,
	at: number,
	window: string,
	cursor: number,
	sign: boolean,
): Found | undefined {
	let negative = sign;
	let designator = designatorAt(ctx, window, cursor);
	if (designator === undefined) return undefined;
	let after = cursor + designator.length;
	if (designator.isCode) {
		if (window[after] === " ") after++;
		// "USD $5": the code says which currency; the symbol adds nothing.
		const symbol = designatorAt(ctx, window, after);
		if (symbol !== undefined && !symbol.isCode) after += symbol.length;
	}
	if (!negative && isMinus(window[after])) {
		negative = true;
		after++;
	}
	// "$ 5.00": one space between the symbol and its amount is still one amount.
	if (window[after] === " " && isAsciiDigit(window[after + 1])) after++;
	const amount = AMOUNT.exec(window.slice(after));
	if (amount === null) return undefined;
	let end = at + after + amount[0].length;
	const leftAlone = (stop: number, why: string) =>
		untouched(ctx, at, stop, "left_alone", why);
	const notSaid = MAGNITUDE_LEFT.exec(ctx.text.slice(end, end + 16));
	if (notSaid !== null)
		return leftAlone(
			end + notSaid[0].length,
			"a magnitude word or letter that is not said",
		);
	let magnitude = "";
	const named = MAGNITUDE.exec(ctx.text.slice(end, end + 30));
	if (named !== null) {
		end += named[0].length;
		magnitude = (named[1] ?? "").trim().toLowerCase();
		const more = MAGNITUDE_LEFT.exec(ctx.text.slice(end, end + 16));
		if (more !== null)
			return leftAlone(
				end + more[0].length,
				"a magnitude word or letter that is not said",
			);
	} else {
		const range = RANGE_WITH_MAGNITUDE.exec(ctx.text.slice(end, end + 48));
		if (range !== null)
			return leftAlone(
				end + range[0].length,
				"a range of amounts with one magnitude word",
			);
	}
	if (!endsClean(ctx.text, end)) return undefined;
	if (!designator.isCode) {
		// "$5.00 TTD": a code written out decides the currency, whatever the symbol means.
		const explicit = CODE_AFTER.exec(ctx.text.slice(end, end + 5));
		const code = explicit?.[1];
		if (explicit !== null && code !== undefined && isKnownCode(ctx, code)) {
			end += explicit[0].length;
			designator = {
				length: designator.length,
				code,
				isCode: true,
				shared: false,
			};
		}
	}
	// "US$5": a symbol glued to letters is some other, longer symbol, not the configured one.
	if (isWordChar(ctx.text[at - 1]))
		return untouched(
			ctx,
			at,
			end,
			"currency_symbol_unresolved",
			"the symbol is glued to the letters before it",
		);
	return finish(ctx, at, end, negative, amount, designator, magnitude);
}

export const moneyAt: Renderer = (ctx, at, window) => {
	let cursor = 0;
	let negative = false;
	if (isMinus(window[0])) {
		if (!signAllowed(ctx.text, at)) return undefined;
		negative = true;
		cursor = 1;
	}
	const found = isAsciiDigit(window[cursor])
		? amountFirst(ctx, at, window, cursor, negative)
		: designatorFirst(ctx, at, window, cursor, negative);
	// "-$5.00 refund" starting a line after a line break: the dash is a list mark, said as
	// written. At the very start of the text "-$5.00" stays a negative amount, one token.
	if (
		found !== undefined &&
		negative &&
		LINE_BREAK_BEFORE.test(ctx.text.slice(Math.max(0, at - 9), at)) &&
		listDashAt(ctx, at, found.end)
	)
		return undefined;
	return found;
};
