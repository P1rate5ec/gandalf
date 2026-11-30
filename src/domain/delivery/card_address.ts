import { cardsWithin } from "../safety/card_brands.js";
import { normalizeSpokenText } from "../safety/normalize_text.js";
import {
	cardNumbersIn,
	passesLuhn,
	redactCardNumbers,
} from "../safety/redact_card_numbers.js";

/*
 * An address that may be a card number (D-116's rule, from the safety checks) is never shown and
 * never approved; a card number in a message's words or a person's name is shown with the mark
 * the safety checks put in its place. One place for both, for every page, tool and command.
 */

/** D-116's line, in place of an address that may be a card number. */
export const NOT_SHOWN = "a number not shown (it may be a card number)";
/** Why no yes is taken for it, on any path. */
export const CANNOT_APPROVE =
	"Its address may be a card number, so it cannot be approved here.";

/** Its digits are a Luhn number of a card's length, or hold a card-shaped one. */
export function mayBeCardAddress(address: string | null): boolean {
	if (address === null) return false;
	const digits = normalizeSpokenText(address).replace(/\D/g, "");
	return (
		(digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) ||
		cardsWithin(digits).length > 0
	);
}

/** The address, or D-116's line in its place. */
export const shownAddress = (address: string): string =>
	mayBeCardAddress(address) ? NOT_SHOWN : address;

/** The text with each card number in it replaced by the mark; a text with none, as it is. */
export function withoutCardNumbers(text: string): string;
export function withoutCardNumbers(text: string | null): string | null;
export function withoutCardNumbers(text: string | null): string | null {
	if (text === null || cardNumbersIn(text).length === 0) return text;
	return redactCardNumbers(text).text;
}
