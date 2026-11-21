import { CALENDAR_WORD_AHEAD } from "./calendar_words.js";
import type { SpeechOptions } from "./options.js";
import type { NoteKind, PauseStrength, Piece, SegmentKind } from "./types.js";

/**
 * What every renderer shares: the contract between the scanner and a renderer, and the
 * boundary tests that decide whether a number-like token stands cleanly on its own.
 *
 * A renderer looks only at a bounded window of the text starting at the position it is
 * asked about, so one attempt costs a bounded amount of work whatever the input is.
 */

/** How far ahead of a position a renderer may look. No rendered token is longer. */
export const WINDOW = 128;
/** A match this close to the end of a cut-off window is not trusted (its end was not seen). */
export const WINDOW_MARGIN = 8;

export interface NoteDraft {
	readonly kind: NoteKind;
	readonly detail: string;
}

/** A renderer's answer: the token ends at `end` (an index into the whole text). */
export interface Found {
	readonly end: number;
	readonly kind: SegmentKind;
	readonly pieces: readonly Piece[];
	readonly notes?: readonly NoteDraft[];
}

export interface ScanContext {
	readonly text: string;
	readonly options: SpeechOptions;
	/** Configured currency symbols, longest first. */
	readonly symbols: readonly string[];
	/** Kind and end of the last segment that was not white space. */
	lastKind: SegmentKind | undefined;
	lastEnd: number;
	/** End of the last segment said as a time (a list of times continues from it). */
	lastTimeEnd: number;
	/** End of the last segment said as a date (a time may stand beside it). */
	lastDateEnd: number;
	/** Facts about the whole text, worked out once when first asked for. */
	readonly facts: { twentyFourHour?: boolean };
}

/**
 * A table entry only when the table itself holds the key: an inherited name
 * ("constructor", or anything added to Object.prototype) is never an entry.
 */
export function own<T>(
	table: Readonly<Record<string, T>>,
	key: string,
): T | undefined {
	return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** `at` is an index into `ctx.text`; `window` is `ctx.text.slice(at, at + WINDOW)`. */
export type Renderer = (
	ctx: ScanContext,
	at: number,
	window: string,
) => Found | undefined;

export const words = (text: string): Piece => ({ kind: "words", text });
export const pause = (strength: PauseStrength): Piece => ({
	kind: "pause",
	strength,
});

export function said(kind: SegmentKind, end: number, text: string): Found {
	return { kind, end, pieces: [words(text)] };
}

/** The token is recognised and deliberately said as written. */
export function untouched(
	ctx: ScanContext,
	at: number,
	end: number,
	kind: NoteKind,
	detail: string,
): Found {
	return {
		kind: "untouched",
		end,
		pieces: [words(ctx.text.slice(at, end))],
		notes: [{ kind, detail }],
	};
}

/** Word groups joined by a short pause: "eight seven six" (pause) "five five five". */
export function grouped(groups: readonly string[]): Piece[] {
	const pieces: Piece[] = [];
	for (const group of groups) {
		if (pieces.length > 0) pieces.push(pause("short"));
		pieces.push(words(group));
	}
	return pieces;
}

const NON_ASCII_WORD = /[\p{L}\p{N}\p{M}]/u;
const FORMAT_OR_CONTROL = /[\p{Cf}\p{Cc}]/u;

export const isAsciiDigit = (char: string | undefined): boolean =>
	char !== undefined && char >= "0" && char <= "9";

/** A letter, digit or combining mark in any script; half of a surrogate pair counts too. */
export function isWordChar(char: string | undefined): boolean {
	if (char === undefined) return false;
	const code = char.charCodeAt(0);
	if (code < 128)
		return (
			(code >= 48 && code <= 57) ||
			(code >= 65 && code <= 90) ||
			(code >= 97 && code <= 122)
		);
	if (code >= 0xd800 && code <= 0xdfff) return true;
	return NON_ASCII_WORD.test(char);
}

/** An invisible format or control character (direction marks, zero-width characters). */
export function isInvisible(char: string | undefined): boolean {
	if (char === undefined) return false;
	const code = char.charCodeAt(0);
	if (code === 9 || code === 10 || code === 13) return false;
	return code < 32 || (code >= 127 && FORMAT_OR_CONTROL.test(char));
}

const JOINS_DIGITS = ".,:/-";
const CURRENCY_SIGN = /\p{Sc}/u;

/**
 * True when a number-like token may start at `at`: it is not the tail of a longer word or of
 * a punctuated number ("1.2.3", "12-34"), not a decimal with no whole part (".5"), and not
 * glued to an invisible character.
 */
export function startsClean(text: string, at: number): boolean {
	const before = text[at - 1];
	if (before === undefined) return true;
	if (isWordChar(before) || isInvisible(before)) return false;
	// "$5-10": digits after a currency symbol belong to an amount the money renderer refused.
	if (CURRENCY_SIGN.test(before)) return false;
	if (JOINS_DIGITS.includes(before)) {
		const earlier = text[at - 2];
		if (isAsciiDigit(earlier)) return false;
		// ".5", "$.50": a decimal with no whole part is not read as a whole number.
		if (before === "." && !isWordChar(earlier)) return false;
	}
	return true;
}

/**
 * True when a number-like token may end at `end`: no letter or digit follows, no punctuated
 * digit follows ("1,24", "10:3"), and no invisible character is glued on.
 */
export function endsClean(text: string, end: number): boolean {
	const after = text[end];
	if (after === undefined) return true;
	if (isWordChar(after) || isInvisible(after)) return false;
	return !(JOINS_DIGITS.includes(after) && isAsciiDigit(text[end + 1]));
}

/** A minus sign counts as a sign only at the start, after a space or after an opening bracket. */
export function signAllowed(text: string, at: number): boolean {
	const before = text[at - 1];
	return before === undefined || /[\s([]/.test(before);
}

export const isMinus = (char: string | undefined): boolean =>
	char === "-" || char === "−";

/**
 * An abbreviation's own full stop was consumed up to `end`. It is still said when it also
 * ends the sentence: at the end of the text, or before white space and a capital letter
 * that does not start a weekday or month name ("10 a.m. Tuesday" runs on). Anywhere else
 * (before a small letter, a digit, a symbol or a comma) it was only the abbreviation's, and
 * is dropped.
 */
export function keepsFullStop(text: string, end: number): boolean {
	if (isLastInText(text, end)) return true;
	const space = /^\s+(?=\p{Lu})/u.exec(text.slice(end, end + 4));
	if (space === null) return false;
	const next = end + space[0].length;
	return !CALENDAR_WORD_AHEAD.test(text.slice(next, next + 12));
}

/** True when only white space (at most a few characters of it) follows `end`. */
export function isLastInText(text: string, end: number): boolean {
	return end + 4 >= text.length && text.slice(end).trim() === "";
}

/** "a" or "an" before a spoken unit name. */
export const article = (noun: string): string =>
	/^(?:[aeio]|hour)/.test(noun) ? "an" : "a";
