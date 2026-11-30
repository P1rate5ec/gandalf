import { cardsWithin } from "../../domain/safety/card_brands.js";
import { normalizeSpokenText } from "../../domain/safety/normalize_text.js";
import { passesLuhn } from "../../domain/safety/redact_card_numbers.js";

/*
 * An address a yes would cover is shown whole, unless it may be a card number (D-116's rule, from
 * the safety checks): then it is not shown, and it cannot be approved.
 */

export const NOT_SHOWN = "a number not shown (it may be a card number)";

/** Its digits are a Luhn number of a card's length, or hold a card-shaped one. */
export function mayBeCardAddress(address: string | null): boolean {
	if (address === null) return false;
	const digits = normalizeSpokenText(address).replace(/\D/g, "");
	return (
		(digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) ||
		cardsWithin(digits).length > 0
	);
}
