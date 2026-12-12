import { redactCardNumbers } from "../../domain/safety/index.js";

/*
 * The small rules every answer of the phone API keeps (docs/mobile/api-contract.md): times as
 * ISO 8601 UTC, money as integer minor units with a currency, card numbers never out.
 */

export interface Money {
	readonly minor: number;
	readonly currency: string;
}

/** Integer minor units only; anything else is not money and is refused loudly. */
export function money(minor: number, currency: string): Money {
	if (!Number.isSafeInteger(minor))
		throw new Error("phone api: money must be integer minor units");
	return { minor, currency };
}

/** null for an unknown sum or currency. */
export const moneyOrNull = (
	minor: number | null | undefined,
	currency: string | null | undefined,
): Money | null =>
	minor === null ||
	minor === undefined ||
	currency === null ||
	currency === undefined
		? null
		: money(minor, currency);

export const iso = (at: Date): string => at.toISOString();
export const isoOrNull = (at: Date | null | undefined): string | null =>
	at === null || at === undefined ? null : at.toISOString();

/** Every text that leaves: unchanged unless it held a card number, which is removed (invariant 6). */
export function clean(text: string): string {
	const found = redactCardNumbers(text);
	return found.redactions === 0 ? text : found.text;
}
export const cleanOrNull = (text: string | null | undefined): string | null =>
	text === null || text === undefined ? null : clean(text);

/** Whether a text would be changed by the redaction. */
export const holdsCard = (text: string): boolean =>
	redactCardNumbers(text).redactions > 0;

/** "12.34" for minor units of a two-decimal currency; only ever for words, never for sums. */
export function amountWords(minor: number, currency: string): string {
	const sign = minor < 0 ? "-" : "";
	const abs = Math.abs(minor);
	return `${currency} ${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** The error shape of the contract. */
export const problem = (error: string, message: string) => ({ error, message });
