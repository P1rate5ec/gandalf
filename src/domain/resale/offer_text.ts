import {
	extractMoneyAndPercentClaims,
	findSpelledNumbers,
	normalizeSpokenText,
} from "../safety/index.js";

/** What a buyer's own words say about money. A model's reading of them is checked here. */

const BARE =
	/(?<![\d.,])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?![\d.,]*\d)/g;

/** The amounts the text can be read as offering, in minor units. */
export function amountsIn(text: string): Set<number> {
	const out = new Set<number>();
	for (const claim of extractMoneyAndPercentClaims(text))
		if (claim.kind === "money" && claim.amount_cents !== null)
			out.add(claim.amount_cents);
	const normal = normalizeSpokenText(text);
	for (const [digits] of normal.matchAll(BARE))
		out.add(Math.round(Number(digits.replaceAll(",", "")) * 100));
	for (const spelled of findSpelledNumbers(normal))
		out.add(spelled.value * 100);
	return out;
}

export const statesAmount = (text: string, amount_minor: number): boolean =>
	amountsIn(text).has(amount_minor);

const CODES: Readonly<Record<string, RegExp>> = {
	USD: /\bUSD\b|\bUS\s*\$|\bU\.?S\.?\s+(?:dollars?|bucks)\b|\bamerican\b/i,
	CAD: /\bCAD\b|\bCA\s*\$|\bC\$|\bcanadian\b/i,
	EUR: /\bEUR\b|€|\beuros?\b/i,
	GBP: /\bGBP\b|£|\bpounds?\s+sterling\b|\bquid\b/i,
	JPY: /\bJPY\b|¥|\byen\b/i,
	INR: /\bINR\b|₹|\brupees?\b/i,
	MXN: /\bMXN\b|\bpesos?\b/i,
	AUD: /\bAUD\b|\baustralian\b/i,
};

/** The text names money that is not the product's. */
export function namesOtherCurrency(text: string, currency: string): boolean {
	const normal = text.normalize("NFKC");
	return Object.entries(CODES).some(
		([code, pattern]) => code !== currency && pattern.test(normal),
	);
}
