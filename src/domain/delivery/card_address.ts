import { cardsWithin } from "../safety/card_brands.js";
import { normalizeSpokenText } from "../safety/normalize_text.js";
import {
	cardNumbersIn,
	passesLuhn,
	redactCardNumbers,
	splitCardAcross,
} from "../safety/redact_card_numbers.js";

/*
 * What the owner is shown of a message that waits for a yes (invariant 6). An address that may be
 * a card number (D-116's rule, from the call note) is never shown and never approved; a card
 * number in the words or in the person's name is shown as the mark the safety checks put in its
 * place, and such a message is not approved either: a yes never covers what could not be shown
 * whole. One place for this, for the desk's pages and the phone's list alike.
 *
 * Ported from lane/k1-int (m-1) without its change-words box logic: here a message that holds a
 * card number offers no box at all.
 */

/** D-116's line, in place of an address that may be a card number. */
export const NOT_SHOWN = "a number not shown (it may be a card number)";
/** Why no yes is taken for it, on any path. */
export const CANNOT_APPROVE =
	"Its address, its words or the person's name may hold a card number, so it cannot be approved. Decline it.";

/**
 * Its digits, read together, are a Luhn number of a card's length, or hold one of a card's shape
 * (after a 1 or a country code, or joined with an extension).
 */
export function mayBeCardAddress(address: string | null): boolean {
	if (address === null) return false;
	const digits = normalizeSpokenText(address).replace(/\D/g, "");
	return (
		(digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) ||
		cardsWithin(digits).length > 0
	);
}

/** The address, or D-116's line in its place. */
export function shownAddress(address: string): string;
export function shownAddress(address: string | null): string | null;
export function shownAddress(address: string | null): string | null {
	return address !== null && mayBeCardAddress(address) ? NOT_SHOWN : address;
}

/** The text with each card number in it replaced by the mark; a text with none, as it is. */
export function withoutCardNumbers(text: string): string;
export function withoutCardNumbers(text: string | null): string | null;
export function withoutCardNumbers(text: string | null): string | null {
	if (text === null) return null;
	const found = redactCardNumbers(text);
	return found.redactions === 0 ? text : found.text;
}

/** A card number in the name, in the words, or split between the two as they are read together. */
export function holdsCardNumber(
	name: string | null,
	words: string | null,
): boolean {
	return (
		(name !== null && cardNumbersIn(name).length > 0) ||
		(words !== null && cardNumbersIn(words).length > 0) ||
		(name !== null &&
			words !== null &&
			splitCardAcross(name, words) !== undefined)
	);
}

/** Any of the three: the address, the name or the words (or between the last two). */
export const mayHoldCard = (message: {
	readonly address: string | null;
	readonly name: string | null;
	readonly words: string | null;
}): boolean =>
	mayBeCardAddress(message.address) ||
	holdsCardNumber(message.name, message.words);

/** The name and the words as shown: a card number in either, or split between them, is the mark. */
export function cardlessPair<W extends string | null>(
	name: string | null,
	words: W,
): { name: string | null; words: W } {
	const shownName = withoutCardNumbers(name);
	const shownWords = withoutCardNumbers(words) as W;
	if (shownName === null || shownWords === null)
		return { name: shownName, words: shownWords };
	const split = splitCardAcross(shownName, shownWords);
	return split === undefined
		? { name: shownName, words: shownWords }
		: { name: split.previous, words: split.current as W };
}
