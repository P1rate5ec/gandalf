import { cardinalWords, digitWords } from "./number_words.js";
import type { CurrencySpeech } from "./options.js";
import {
	endsClean,
	type Found,
	isAsciiDigit,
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
 * Money: an amount with a currency symbol or ISO code before or after it. The amount is read
 * as two whole numbers (main unit and decimals), never through a binary fraction. What a
 * currency is called, and which currency a symbol means, comes only from options.
 */

const AMOUNT = /^(\d{1,3}(?:,\d{3}){1,3}|\d{1,12})(?:\.(\d{1,4}))?/;
/** Symbols recognised as money even when options do not say which currency they mean. */
const BARE_SYMBOLS = "$€£¥₹";
const LETTERED_SYMBOL = /^[A-Za-z]{1,3}[$€£¥₹]/;
/**
 * ISO 4217 codes recognised next to an amount without being configured (the Caribbean and
 * the large currencies). A code names its currency; only its spoken name needs options.
 * Three capitals that are not here and not configured ("AMP", "PSI") are not money.
 */
const RECOGNISED_CODES = new Set(
	"USD CAD EUR GBP TTD JMD BBD XCD BSD BZD GYD KYD HTG DOP SRD AWG AUD NZD MXN JPY CNY INR CHF".split(
		" ",
	),
);

const isKnownCode = (ctx: ScanContext, code: string): boolean =>
	RECOGNISED_CODES.has(code) || ctx.options.currencies[code] !== undefined;
/** A code written after a symbol amount: "$5.00 TTD". */
const EXPLICIT_CODE = /^ ([A-Z]{3})(?![\p{L}\p{N}])/u;

interface Designator {
	readonly length: number;
	/** The currency, or undefined for a symbol options do not resolve. */
	readonly code: string | undefined;
	readonly isCode: boolean;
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
				code: ctx.options.currencySymbols[symbol],
				isCode: false,
			};
	}
	const first = window[at];
	if (first !== undefined && BARE_SYMBOLS.includes(first))
		return { length: 1, code: undefined, isCode: false };
	// "US$", "J$": a lettered symbol that options do not list is unresolved as a whole.
	const lettered = LETTERED_SYMBOL.exec(window.slice(at, at + 4));
	if (lettered !== null)
		return { length: lettered[0].length, code: undefined, isCode: false };
	const code = window.slice(at, at + 3);
	if (
		/^[A-Z]{3}$/.test(code) &&
		isKnownCode(ctx, code) &&
		!/\p{L}/u.test(window[at + 3] ?? "")
	)
		return { length: 3, code, isCode: true };
	return undefined;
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
	code: string,
	currency: CurrencySpeech | undefined,
): string | undefined {
	const wholeDigits = wholeRaw.replaceAll(",", "");
	if (wholeDigits.length > 1 && wholeDigits.startsWith("0")) return undefined;
	const and = ctx.options.hundredsAnd;
	const whole = Number(wholeDigits);
	const spelledCode = code.split("").join(" ");
	const major = (count: number) =>
		currency === undefined ? spelledCode : plural(currency.major, count);
	const minorDigits = currency?.minorDigits ?? 2;
	const noDecimals = decimals === undefined || /^0+$/.test(decimals);
	let spoken: string;
	if (noDecimals) {
		spoken = `${cardinalWords(whole, and)} ${major(whole)}`;
	} else if (
		currency?.minor !== undefined &&
		minorDigits > 0 &&
		decimals.length <= minorDigits
	) {
		const minor = Number(decimals.padEnd(minorDigits, "0"));
		const minorWords = `${cardinalWords(minor, and)} ${plural(currency.minor, minor)}`;
		spoken =
			whole === 0
				? minorWords
				: `${cardinalWords(whole, and)} ${major(whole)} and ${minorWords}`;
	} else {
		// No minor unit to name: say the decimals as written, digit by digit.
		spoken = `${cardinalWords(whole, and)} point ${digitWords(decimals)} ${major(2)}`;
	}
	const isZero =
		whole === 0 && (decimals === undefined || /^0+$/.test(decimals));
	return negative && !isZero ? `minus ${spoken}` : spoken;
}

function finish(
	ctx: ScanContext,
	at: number,
	end: number,
	negative: boolean,
	amount: RegExpExecArray,
	designator: Designator,
): Found | undefined {
	if (designator.code === undefined)
		return untouched(
			ctx,
			at,
			end,
			"currency_symbol_unresolved",
			"options do not say which currency this symbol means",
		);
	const currency = ctx.options.currencies[designator.code];
	const spoken = amountWords(
		ctx,
		negative,
		amount[1] ?? "",
		amount[2],
		designator.code,
		currency,
	);
	if (spoken === undefined) return undefined;
	const found = said("money", end, spoken);
	return currency === undefined
		? {
				...found,
				notes: [
					{
						kind: "currency_name_missing",
						detail: `no spoken name is configured for ${designator.code}; the code was spelled`,
					},
				],
			}
		: found;
}

/** "$1,249.50", "-$5.00", "$-5.00", "TT$100", "EUR 20", "1,249.50 EUR", "20 €". */
export const moneyAt: Renderer = (ctx, at, window) => {
	let cursor = 0;
	let negative = false;
	if (isMinus(window[0])) {
		if (!signAllowed(ctx.text, at)) return undefined;
		negative = true;
		cursor = 1;
	}
	if (isAsciiDigit(window[cursor])) {
		// Amount first, then the symbol or code: "1,249.50 EUR".
		if (!negative && !startsClean(ctx.text, at)) return undefined;
		const amount = AMOUNT.exec(window.slice(cursor));
		if (amount === null) return undefined;
		let after = cursor + amount[0].length;
		if (window[after] === " ") after++;
		const designator = designatorAt(ctx, window, after);
		if (designator === undefined) return undefined;
		const end = at + after + designator.length;
		if (isWordChar(ctx.text[end])) return undefined;
		return finish(ctx, at, end, negative, amount, designator);
	}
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
	if (!endsClean(ctx.text, end)) return undefined;
	if (!designator.isCode) {
		// "$5.00 TTD": a code written out decides the currency, whatever the symbol means.
		const explicit = EXPLICIT_CODE.exec(ctx.text.slice(end, end + 5));
		const code = explicit?.[1];
		if (explicit !== null && code !== undefined && isKnownCode(ctx, code)) {
			end += explicit[0].length;
			designator = { length: designator.length, code, isCode: true };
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
	return finish(ctx, at, end, negative, amount, designator);
};
