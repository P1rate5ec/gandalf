import { passesLuhn } from "./redact_card_numbers.js";

/*
 * The shape of a payment card number: its issuer prefix and the lengths that prefix is issued
 * with. Used only to decide which joined digits ARE the card (a number saved from them is taken
 * back), never to decide that digits are kept: any Luhn-valid run is still redacted.
 */

const BRANDS: readonly (readonly [RegExp, readonly number[]])[] = [
	[/^4/, [13, 16, 19]],
	[/^5[1-5]/, [16]],
	[/^2(?:22[1-9]|2[3-9]|[3-6]|7[01]|720)/, [16]],
	[/^220[0-4]/, [16, 17, 18, 19]],
	[/^3[47]/, [15]],
	[/^3(?:0[0-5]|095|[689])/, [14, 16, 17, 18, 19]],
	[/^35(?:2[89]|[3-8])/, [16, 17, 18, 19]],
	[/^(?:50|5[6-8]|6)/, [13, 14, 15, 16, 17, 18, 19]],
	[/^(?:8[12]|9792)/, [16]],
];

/** Luhn-valid, and as long as a card of its issuer prefix. */
export function isCardShaped(digits: string): boolean {
	return (
		BRANDS.some(
			([prefix, lengths]) =>
				prefix.test(digits) && lengths.includes(digits.length),
		) && passesLuhn(digits)
	);
}

/** Digits that a card of a known issuer could begin with. */
export function couldBeginCard(digits: string): boolean {
	return BRANDS.some(([prefix]) => prefix.test(digits.padEnd(4, "0")));
}
