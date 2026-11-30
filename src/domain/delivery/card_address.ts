import { cardsWithin } from "../safety/card_brands.js";
import { normalizeSpokenText } from "../safety/normalize_text.js";
import {
	CARD_REDACTION_MARK,
	cardNumbersIn,
	cardSpansIn,
	passesLuhn,
	redactCardNumbers,
	splitCardAcross,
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
/** The same for words or a name that hold one (the lead's ruling (a)). */
export const CANNOT_APPROVE_WORDS =
	"Its words or the person's name hold a card number, so it cannot be approved here.";

/** The same for a campaign: its announcement or a template's words hold one. */
export const CANNOT_APPROVE_CAMPAIGN =
	"Its words hold a card number, so it cannot be approved: cancel it and prepare it again with other words.";

/** Why the change-words box was not kept: its marks no longer say which numbers each stands for. */
export const MARKS_MOVED =
	"Some numbers in these words are not shown, and each [card number removed] stands for them. Leave each one where it is, or take every one out and write those numbers again.";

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

/**
 * What stands behind each mark the change-words box shows (cardlessPair's words), in order: the
 * stored digits where the redactor's match may be ordinary numbers (it leaves digits of its own run
 * over, as two phones joined by a comma do, FL-180), else the mark. undefined: the box's marks
 * cannot be told apart, so none is put back.
 */
function behindMarks(
	name: string | null,
	stored: string,
): string[] | undefined {
	const literal: { at: number; is: string }[] = [];
	const { text, spans } = cardSpansIn(stored);
	const shown = spans.length === 0 ? stored : text;
	for (
		let at = shown.indexOf(CARD_REDACTION_MARK);
		at >= 0;
		at = shown.indexOf(CARD_REDACTION_MARK, at + 1)
	)
		literal.push({ at, is: CARD_REDACTION_MARK });
	const marks = [
		...literal,
		...spans.map((span) => ({
			at: span.start,
			is: span.alone ? CARD_REDACTION_MARK : text.slice(span.start, span.end),
		})),
	]
		.sort((a, b) => a.at - b.at)
		.map((mark) => mark.is);
	// A card split between the name and the words: its words' half is the first mark, and a card.
	const box = cardlessPair(name, stored).words;
	const split = box.split(CARD_REDACTION_MARK).length - 1 === marks.length + 1;
	const all = split ? [CARD_REDACTION_MARK, ...marks] : marks;
	return box.split(CARD_REDACTION_MARK).length - 1 === all.length
		? all
		: undefined;
}

/** The change-words box shows a mark for digits that saving it keeps as they are stored. */
export const boxKeepsDigits = (name: string | null, stored: string): boolean =>
	behindMarks(name, stored)?.some((is) => is !== CARD_REDACTION_MARK) ?? false;

/**
 * Digits and the separators between them that run on from the start of `text`, as the redactor
 * reads a run. Anchored at the start and never made to fail, so it takes one pass.
 */
const runFrom = (text: string): string =>
	/^(?:[\s.,/-]*\d+)*/.exec(text)?.[0] ?? "";
/** The same, run back from the end of `text` (read reversed, so it is one pass too). */
const runTo = (text: string): string =>
	[...runFrom([...text].reverse().join(""))].reverse().join("");

/**
 * Where each mark sits: the digits (and the spaces or commas between them) that touch it on either
 * side, mark by mark. Two texts whose marks sit alike give the same list.
 */
function markPlaces(text: string): string[] {
	const parts = normalizeSpokenText(text).split(CARD_REDACTION_MARK);
	return parts
		.slice(1)
		.map((after, index) => `${runTo(parts[index] ?? "")}|${runFrom(after)}`);
}

/**
 * The words the owner keeps from the change-words box (invariant 7: the box never overwrites the
 * stored words with the mark). Each mark left in place stands for what was behind it: a card
 * number stays out, and digits that may be ordinary numbers are kept as they are stored. Words
 * with no mark, or a box with only card numbers behind its marks, are kept as written.
 * undefined: nothing is kept, when digits stand behind a mark and
 * - the marks were moved, some taken out, or a digit was written next to one (the digits each
 *   touches are not the ones the box showed), so which digits each stands for is not known; or
 * - the words kept would not show as written (the stored digits behind a mark, joined to what
 *   was written, would no longer be hidden: invariant 6, fail closed).
 */
export function keptFromBox(
	name: string | null,
	stored: string,
	submitted: string,
): string | undefined {
	const parts = submitted.split(CARD_REDACTION_MARK);
	if (parts.length === 1) return submitted;
	const behind = behindMarks(name, stored);
	if (behind?.every((is) => is === CARD_REDACTION_MARK)) return submitted;
	if (behind === undefined || behind.length !== parts.length - 1)
		return undefined;
	// Where each mark sits, not only how many there are (FL-183).
	const box = markPlaces(cardlessPair(name, stored).words);
	const placed = markPlaces(submitted);
	if (placed.some((at, index) => at !== box[index])) return undefined;
	const kept = parts.reduce(
		(kept, part, index) =>
			`${kept}${behind[index - 1] ?? CARD_REDACTION_MARK}${part}`,
	);
	// What the page shows after the save is exactly what was written.
	return cardlessPair(name, kept).words === normalizeSpokenText(submitted)
		? kept
		: undefined;
}
