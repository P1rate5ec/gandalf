/*
 * D-109 (D10 option A, unit 2): a complete phone number said with phone words closes its digit
 * group, so that the digits after it (an address number, a ZIP, an amount, an extension, a card)
 * are never joined to it into a 13 to 19 digit window that passes Luhn by chance.
 *
 * A complete phone is the first digit groups of a run, written as ASCII digits, of one of these
 * shapes, ending at a group boundary:
 *   3-3-4 ("416 555 0101"), 1-3-3-4 from 1 ("1 416 555 0101"),
 *   one group of ten digits, or of eleven from 1 ("4165550101", "14165550101"),
 *   each of these a North American number (its area code and exchange begin with 2 to 9),
 *   "+" and a country code: "+1 416 555 0101" (a code of one or two digits, then 3-3-4), or "+"
 *   and one group of 8 to 12 digits ("+14165550101").
 * No shape holds 13 or more digits, so a phone is never itself a card's length.
 *
 * It counts only when phone words ("my number is", "call me at", "phone", "cell", "text me at")
 * stand just before it in the same sentence, with no other digits between, and no card words
 * (card, visa, credit, cvv, ...) stand anywhere in the text: that is stricter than the clause of
 * the ruling, so that when in doubt a run is still screened as a card. Anything else is screened
 * as before (fail closed): a run without phone words, a card's groups after "my number is"
 * (4-4-4-4, 4-6-5, 4-4-2), digit words.
 */

export interface DigitGroup {
	readonly start: number;
	readonly end: number;
	readonly digits: string;
}

const CARD_WORDS =
	/\b(?:cards?|visa|master\s*card|amex|american\s+express|discover|credit|debit|cvv2?|cvc2?|cid|security\s+code|expir\w*)\b/i;
/** Phone words, then at most 24 characters of no digit and no sentence end before the phone. */
const PHONE_LEAD =
	/\b(?:numbers?|phone|cell(?:phone)?|mobile|call|text|reach|contact)\b[^\d.!?;]{0,24}$/i;
const ASCII_DIGITS = /^\d+$/;

/** Card words anywhere in `text`: no phone closes there. */
export function hasCardWords(text: string): boolean {
	return CARD_WORDS.test(text);
}

/** Ten digits of a North American number: area code and exchange begin with 2 to 9. */
const NANP = /^[2-9]\d\d[2-9]\d{6}$/;

/** How many groups, from the first, make a complete phone; 0 when they make none. */
function shapeLength(groups: readonly string[], plus: boolean): number {
	const [a = "", b = "", c = "", d = ""] = groups;
	const nanp = (...parts: string[]) =>
		parts.map((part) => part.length).join("-") === "3-3-4" &&
		NANP.test(parts.join(""));
	if (plus) {
		if (a.length >= 8 && a.length <= 12)
			return a.length === 11 && a.startsWith("1") && !NANP.test(a.slice(1))
				? 0
				: 1;
		if (a.length <= 2 && nanp(b, c, d)) return 4;
		return 0;
	}
	if (a.length === 10 && NANP.test(a)) return 1;
	if (a.length === 11 && a.startsWith("1") && NANP.test(a.slice(1))) return 1;
	if (nanp(a, b, c)) return 3;
	if (a === "1" && nanp(b, c, d)) return 4;
	return 0;
}

/**
 * How many of `run`'s groups, from its first, are a complete phone said with phone words in
 * `text` (where the groups were found); 0 when they are none.
 */
export function completePhoneGroups(
	text: string,
	run: readonly DigitGroup[],
): number {
	const head = run[0];
	if (head === undefined || hasCardWords(text)) return 0;
	const before = text.slice(0, head.start);
	if (!PHONE_LEAD.test(before)) return 0;
	const groups: string[] = [];
	for (const group of run.slice(0, 4)) {
		if (!ASCII_DIGITS.test(text.slice(group.start, group.end))) break;
		groups.push(group.digits);
	}
	return shapeLength(groups, before.endsWith("+"));
}

/**
 * `run` cut after a complete phone at its start: the phone's groups and the rest, each a run of
 * its own. A run with no such phone comes back whole.
 */
export function splitAtPhone<G extends DigitGroup>(
	text: string,
	run: readonly G[],
): G[][] {
	const count = completePhoneGroups(text, run);
	if (count === 0 || count > run.length) return [[...run]];
	const rest = run.slice(count);
	return rest.length === 0
		? [run.slice(0, count)]
		: [run.slice(0, count), rest];
}
