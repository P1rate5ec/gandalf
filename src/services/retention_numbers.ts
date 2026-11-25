import { parsePhoneNumberFromString } from "libphonenumber-js";

/*
 * A contact's number as the owner may have written or said it, as regular expressions for
 * PostgreSQL: any spacing and punctuation between the digits, with or without the country's
 * code, and digits said as words ("oh", "double five"). Every digit has to be there, in order,
 * with nothing else between: an amount, a date, a longer number or another country's is not it.
 * Not read: pairs said as one number ("fifty five", "twenty three", "eight hundred").
 */

/** The fewest digits that are looked for: anything shorter is a price, a size or a count. */
const MIN_DIGITS = 7;

/** Spaces of every width, marks and dashes; no colon, no money sign. */
const GAP_CHARS = String.raw`[[:space:]().,/_·•\u2010-\u2015\u2212\u00a0\u2007\u2009\u202f\u200b-\u200f\u2060-]`;
const GAP = `(?:${GAP_CHARS}{0,6}(?:${GAP_CHARS}(?:dash|hyphen|dot|point|space|slash)${GAP_CHARS}{1,4})?)`;
const WORD_END = "(?![[:alpha:]])";
const WORDS = [
	"zero|oh|o|nought",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
];
const oneOf = (digit: string): string =>
	`(?:${digit}|(?:${WORDS[Number(digit)]})${WORD_END})`;

/** `length` times the same digit, each way it can be said: "five five", "double five". */
function sameDigits(digit: string, length: number): string {
	const ways = (left: number): string[] => {
		if (left === 0) return [""];
		const out: string[] = [];
		for (const [take, said] of [
			[1, oneOf(digit)],
			[2, `double${GAP}${oneOf(digit)}`],
			[3, `triple${GAP}${oneOf(digit)}`],
		] as const)
			if (take <= left)
				out.push(
					...ways(left - take).map((rest) =>
						rest === "" ? said : `${said}${GAP}${rest}`,
					),
				);
		return out;
	};
	// A longer run of one digit is in no number anybody has: said one by one, it is found.
	return length > 4
		? Array.from({ length }, () => oneOf(digit)).join(GAP)
		: `(?:${ways(length).join("|")})`;
}

const spelled = (digits: string): string =>
	(digits.match(/(\d)\1*/g) ?? [])
		.map((run) => sameDigits(run.charAt(0), run.length))
		.join(GAP);

/* "4,165,550.12" and "51234.56" are amounts and "2026-11-25" is a day, whatever the digits. */
const NOT_AN_AMOUNT = String.raw`(?![0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?(?![0-9]|[,.][0-9]))(?![0-9]+\.[0-9]{1,2}(?![0-9]|[-./][0-9]))`;
const NOT_A_DAY =
	"(?![0-9]{4}[-./][0-9]{2}[-./][0-9]{2}(?![0-9]))(?![0-9]{2}[-./][0-9]{2}[-./][0-9]{4}(?![0-9]))";
/*
 * Not inside a longer number, not after a money sign, and not after another country's code: "+52",
 * "0052" or "011 52", with the 1 that some countries have behind it. The contact's own code is
 * part of the number, so it begins before the code.
 */
const CODE = `(?:\\+|(?<![0-9])(?:00|011))${GAP_CHARS}{0,3}[0-9]{1,3}${GAP_CHARS}{1,3}(?:1${GAP_CHARS}{1,3})?`;
const START = `(?<![0-9])(?<![0-9][.,])(?<!${CODE})(?<![$€£¥][[:space:]]?)(?:(?![[:alpha:]])|(?<![[:alpha:]]))`;
/* Whatever word follows: "416 555 0123 Bucks County" is the number. */
const END = "(?![0-9])";

function whole(country: string | undefined, national: string): string {
	const prefix =
		country === undefined
			? ""
			: `(?:(?:\\+|00|011)?${GAP}${spelled(country)}${GAP})?`;
	// Outside North America a number is also written with a zero in front.
	const trunk =
		country === undefined || country === "1" ? "" : `(?:${oneOf("0")}${GAP})?`;
	return `${START}${NOT_AN_AMOUNT}${NOT_A_DAY}${prefix}${trunk}${spelled(national)}${END}`;
}

const NORTH_AMERICAN = /^1?([2-9]\d{2}[2-9]\d{6})$/;

/** What finds this number in a text; nothing for one that is too short to be one. */
export function numberPattern(phone: string): string | undefined {
	const given = phone.trim().replace(/(?:ext|x|#)[\s\S]*$/i, "");
	const digits = given.replace(/\D/g, "");
	if (digits.length < MIN_DIGITS || digits.length > 15) return undefined;
	if (given.startsWith("+")) {
		const parsed = parsePhoneNumberFromString(given);
		if (parsed !== undefined && parsed.nationalNumber.length >= MIN_DIGITS)
			return whole(parsed.countryCallingCode, parsed.nationalNumber);
	}
	const [, area] = NORTH_AMERICAN.exec(digits) ?? [];
	return area === undefined ? whole(undefined, digits) : whole("1", area);
}
