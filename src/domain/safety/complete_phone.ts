/*
 * D-109 (D10 option A, unit 2), as amended by fix round 1 (review D-1, D-2) and by D-118, D-119 and
 * D-122: a complete phone number said with phone words is ATOMIC. A card window may hold the whole
 * phone, starting at or before its first digit (or right after its leading 1 / +cc, spaced or run
 * together), or none of it. Such a window is judged on Luhn alone, as without the rule, and it may
 * end anywhere (inside a spoken group too). Only a window that starts inside the phone, or takes
 * only part of it, is refused: so the phone is never cut into by a chance Luhn run, and a card
 * said after it is still found whole.
 *
 * A complete phone is the first digit groups of a run, written as ASCII digits, of one of these
 * shapes (each North American: area code and exchange begin with 2 to 9, unless after "+"):
 *   3-3-4 ("416 555 0101"), 1-3-3-4 from 1 ("1 416 555 0101"),
 *   one group of ten digits, or of eleven from 1 ("4165550101", "14165550101"),
 *   "+" and a code of one or two digits, then 3-3-4 ("+1 416 555 0101"), or "+" and one group of
 *   8 to 12 digits ("+14165550101"; its code is one to three digits, so a window may start after
 *   any of them: fail closed).
 * No shape holds 13 or more digits, so a phone is never itself a card's length.
 *
 * It counts only when phone words ("my number is", "call me at", "phone", "cell", "text me at")
 * stand just before it in the same sentence, with no other digits between, and no card words
 * (card, visa, credit, cvv, ...) stand anywhere in the text (stricter than the clause of the
 * ruling: when in doubt a run is screened as before). D-2: the card words are read once per text
 * (the caller passes `cardWords`) and the phone words only in a bounded look-back before the run,
 * so the screen stays linear in the text's length.
 */

export interface DigitGroup {
	readonly start: number;
	readonly end: number;
	readonly digits: string;
}

/**
 * A complete phone at the start of a run: how many groups it takes, and the digit offsets (from
 * its first digit) right after its 1 / +cc, where a window holding the rest of it may also start.
 */
export interface PhoneShape {
	readonly groups: number;
	readonly leads: readonly number[];
}

export const NO_PHONE: PhoneShape = { groups: 0, leads: [] };

const CARD_WORDS =
	/\b(?:cards?|visa|master\s*card|amex|american\s+express|discover|credit|debit|cvv2?|cvc2?|cid|security\s+code|expir\w*)\b/i;
/** Phone words, then at most 24 characters of no digit and no sentence end before the phone. */
const PHONE_LEAD =
	/\b(?:numbers?|phone|cell(?:phone)?|mobile|call|text|reach|contact)\b[^\d.!?;]{0,24}$/i;
/**
 * How far back the phone words are looked for: the longest word (9) and its 24 characters fit
 * well inside it, so a match never begins at the look-back's first character and reads the same
 * as over the whole text before the run.
 */
const LOOK_BACK = 40;
const ASCII_DIGITS = /^\d+$/;
const NANP = /^[2-9]\d\d[2-9]\d{6}$/;

/** Card words anywhere in `text`: no phone is complete there. Read once per text (D-2). */
export function hasCardWords(text: string): boolean {
	return CARD_WORDS.test(text);
}

/** Phone words just before `at` in `text`, read in a bounded look-back. */
function phoneWordsBefore(text: string, at: number): boolean {
	return PHONE_LEAD.test(text.slice(Math.max(0, at - LOOK_BACK), at));
}

function nanp(...parts: string[]): boolean {
	return (
		parts.map((part) => part.length).join("-") === "3-3-4" &&
		NANP.test(parts.join(""))
	);
}

function shapeOf(groups: readonly string[], plus: boolean): PhoneShape {
	const [a = "", b = "", c = "", d = ""] = groups;
	if (plus) {
		if (a.length >= 8 && a.length <= 12) return { groups: 1, leads: [1, 2, 3] };
		return a.length <= 2 && nanp(b, c, d)
			? { groups: 4, leads: [a.length] }
			: NO_PHONE;
	}
	if (NANP.test(a)) return { groups: 1, leads: [] };
	if (a.length === 11 && a.startsWith("1") && NANP.test(a.slice(1)))
		return { groups: 1, leads: [1] };
	if (nanp(a, b, c)) return { groups: 3, leads: [] };
	return a === "1" && nanp(b, c, d) ? { groups: 4, leads: [1] } : NO_PHONE;
}

/**
 * The complete phone said with phone words at the start of `run` (groups found in `text`);
 * NO_PHONE when there is none. `cardWords`: hasCardWords of the text (or texts) it belongs to.
 */
export function phoneAt(
	text: string,
	run: readonly DigitGroup[],
	cardWords: boolean,
): PhoneShape {
	const head = run[0];
	if (head === undefined || cardWords) return NO_PHONE;
	if (!phoneWordsBefore(text, head.start)) return NO_PHONE;
	const groups: string[] = [];
	for (const group of run.slice(0, 4)) {
		if (!ASCII_DIGITS.test(text.slice(group.start, group.end))) break;
		groups.push(group.digits);
	}
	return shapeOf(groups, text[head.start - 1] === "+");
}

/** Where a window may start in a phone's digits: its first digit, or right after its 1 / +cc. */
export function phoneStartAllowed(phone: PhoneShape, offset: number): boolean {
	return offset === 0 || phone.leads.includes(offset);
}
