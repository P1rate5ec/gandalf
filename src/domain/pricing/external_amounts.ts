import { minorDigits } from "./currency_units.js";

/*
 * An amount another system reports as a decimal (QuickBooks Online's TotalAmt and Balance are JSON
 * numbers such as 1234.5), made into integer minor units of its currency here, in the one place that
 * decides money (invariant 4; D-157). Exact or nothing: more decimals than the currency has, an
 * exponent, a currency the platform does not know, or a value past the safe integers is undefined,
 * and the caller leaves that record out. Never rounded.
 */

const DECIMAL = /^(-?)(\d{1,15})(?:\.(\d{1,12}))?$/;

/** "1234.5" CAD -> 123450; "500" JPY -> 500; "1.005" CAD -> undefined (a third decimal). */
export function decimalTextToMinor(
	text: string,
	currency: string,
): number | undefined {
	const digits = minorDigits(currency);
	if (digits === undefined) return undefined;
	const match = DECIMAL.exec(text.trim());
	if (match === null) return undefined;
	const [, sign, whole = "", fraction = ""] = match;
	const significant = fraction.replace(/0+$/, "");
	if (significant.length > digits) return undefined;
	const minor =
		BigInt(whole) * 10n ** BigInt(digits) +
		BigInt(significant.padEnd(digits, "0") || "0");
	const signed = sign === "-" ? -minor : minor;
	if (
		signed > BigInt(Number.MAX_SAFE_INTEGER) ||
		signed < BigInt(Number.MIN_SAFE_INTEGER)
	)
		return undefined;
	return Number(signed);
}

/** The same for a JSON number: written out as the shortest decimal JavaScript gives it. */
export function jsonNumberToMinor(
	value: unknown,
	currency: string,
): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	const text = String(value);
	return /e/i.test(text) ? undefined : decimalTextToMinor(text, currency);
}
