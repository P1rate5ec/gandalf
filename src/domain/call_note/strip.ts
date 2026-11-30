import { cardsWithin } from "../safety/card_brands.js";
import {
	maskLongNumbers,
	NUMBER_REMOVED_MARK,
} from "../safety/mask_long_numbers.js";
import { normalizeSpokenText } from "../safety/normalize_text.js";
import {
	CARD_REDACTION_MARK,
	passesLuhn,
	redactCardNumbers,
	SECURITY_CODE_REDACTION_MARK,
} from "../safety/redact_card_numbers.js";
import { cleanUntrustedText } from "../safety/untrusted_text.js";
import { digitCount } from "./digits.js";

/*
 * What a note may show of a name, of a catalogue name and of a number. It reaches a lock screen,
 * so a caller's own words are the attack: nothing that a phone or a browser makes a link of,
 * nothing that cannot be seen, no digits long enough to be a number.
 */

export const MAX_SHOWN_NAME = 60;

const MARKS = [
	CARD_REDACTION_MARK,
	SECURITY_CODE_REDACTION_MARK,
	NUMBER_REMOVED_MARK,
].map((mark) => mark.toLowerCase());

/** Never in a name: an address, a path, a tag, a scheme. */
const LINK_CHARS = /[/\\@<>]|\p{L}:\S/u;
/** A host name: something, a full stop (a browser reads U+3002 as one), two letters of any script. */
const HOST = /[^\s.。][.。]\p{L}[\p{L}\p{M}\p{N}-]/u;
/** The note's own mark is not a caller's to say. */
const OWN_MARK = /\bconfirmed\b/i;

const isLink = (word: string): boolean =>
	LINK_CHARS.test(word) || HOST.test(word);

/** More digits than this in one name, however spaced, and it shows nothing. */
const MAX_NAME_DIGITS = 4;
/** A full stop, a space, a capital: where one sentence ends and the next begins. */
const SENTENCE_BREAK = /[.。]\s+[\p{Lu}\p{Lt}]/gu;
/** The stop ends a word of one letter: an initial ("J. Lee", "J.R. Smith"). */
const INITIAL_BEFORE = /(?:^|[^\p{L}\p{M}])\p{L}\p{M}*$/u;

/** A name that reads as sentences may be read as the note's own ("Maria. Call back"). */
function readsAsSentences(text: string): boolean {
	for (const found of text.matchAll(SENTENCE_BREAK))
		if (!INITIAL_BEFORE.test(text.slice(0, found.index))) return true;
	return false;
}

function cut(text: string): string {
	if (text.length <= MAX_SHOWN_NAME) return text;
	const short = text.slice(0, MAX_SHOWN_NAME);
	const last = short.charCodeAt(short.length - 1);
	return (last >= 0xd800 && last <= 0xdbff ? short.slice(0, -1) : short).trim();
}

/** A stored name as it may be shown; null when nothing of it is fit to show. */
export function shownName(stored: unknown): string | null {
	const text = cleanUntrustedText(cleanUntrustedText(stored).normalize("NFKC"));
	const lower = text.toLowerCase();
	if (MARKS.some((mark) => lower.includes(mark))) return null;
	// After NFKC, a full-width digit counts as the digit it is; a Chinese numeral and a digit said
	// as a word count too (D-116).
	if (digitCount(text) > MAX_NAME_DIGITS) return null;
	const left = text
		.split(/\s+/u)
		.filter((word) => word !== "" && !isLink(word))
		.join(" ");
	if (left === "" || OWN_MARK.test(left) || readsAsSentences(left)) return null;
	// Against the same normal form: a hyphen it rewrites is no number.
	if (maskLongNumbers(left) !== normalizeSpokenText(left)) return null;
	if (mayBeCard(left)) return null;
	return cut(left);
}

const NORTH_AMERICAN = /^\+1(\d{3})(\d{3})(\d{4})((?: ext \d+)?)$/;

export function shownPhone(stored: string): string {
	return stored.replace(NORTH_AMERICAN, "$1 $2 $3$4");
}

/**
 * The digits, number and extension together, may be a payment card's: a card window in the text
 * (RD-2's rules), all of its digits making one Luhn-valid card length, or a card-shaped run among
 * them. The call page's own single-number check (C-6) beside the note's one screening (rule G).
 */
export function mayBeCard(stored: string): boolean {
	const digits = normalizeSpokenText(stored).replace(/\D/g, "");
	return (
		redactCardNumbers(stored).redactions > 0 ||
		(digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) ||
		cardsWithin(digits).length > 0
	);
}
