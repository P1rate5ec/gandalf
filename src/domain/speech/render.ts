import {
	cardinalWords,
	digitWords,
	ordinalWords,
	yearWords,
} from "./number_words.js";

/**
 * The words a voice says for one written sentence, applied just before synthesis. The written
 * sentence is what is checked, stored and reported (/spoken); this never goes back into it.
 *
 * A thing is put into words only when its form leaves no doubt what it is: an amount with "$", a
 * time with AM or PM, a date with its month's name (or ISO), a ten-digit phone number, a number
 * called a reference. Anything else, and anything inside a run of 13 or more digits (a card
 * number's shape), is left exactly as written. No amount, date or digit is ever changed.
 *
 * "$" is said "dollars": in this product only US and Canadian dollars are written with it
 * (`formatMoneyForSpeech`); another currency is written with its code and left alone.
 */

const CARD_LIKE = /\d(?:[\s.,/-]{0,3}\d){12,}/gu;

/** Not inside a word, a number, a sign or a range. */
const CLEAN_BEFORE = "(?<![\\p{L}\\p{N}$€£¥.,:/+-])";
const CLEAN_AFTER = "(?![\\p{L}\\p{N}])(?![.,:/]\\p{N})(?! ?[-–—/] ?[$\\p{N}])";

const MONEY = new RegExp(
	`${CLEAN_BEFORE}\\$(\\d{1,3}(?:,\\d{3}){1,2}|\\d{1,9})(?:\\.(\\d{2}))?${CLEAN_AFTER}(?! ?(?:k|m|b|bn|mil|grand|hundred|thousand|million|billion|trillion|[A-Z]{3})(?!\\p{L}))`,
	"gu",
);
const TIME = new RegExp(
	`${CLEAN_BEFORE}(?<![-–—] ?)(1[0-2]|0?[1-9])(?::([0-5]\\d))? ?([AaPp])(?:[Mm]|\\.[Mm]\\.?)(?![\\p{L}\\p{N}])`,
	"gu",
);
const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DATE = new RegExp(
	`${CLEAN_BEFORE}(${MONTHS.join("|")}) (\\d{1,2})(st|nd|rd|th)?(?:, (20[1-9]\\d))?${CLEAN_AFTER}`,
	"gu",
);
const ISO_DATE = new RegExp(
	`${CLEAN_BEFORE}(20[1-9]\\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])(?![\\p{L}\\p{N}])(?![-.,:/]\\p{N})`,
	"gu",
);
const PHONE = new RegExp(
	`(?<![\\p{L}\\p{N}$.,:/+(-])(?:\\+1[ .-]?)?(?:\\((\\d{3})\\) ?|(\\d{3})[ .-]?)(\\d{3})[ .-]?(\\d{4})${CLEAN_AFTER}`,
	"gu",
);
const REFERENCE =
	/((?:order|reference|confirmation|ticket|invoice|booking|visit|request|PO) (?:(?:number|code)(?: is)?:? ?#?|#)\s?)(\d{3,10})(?![\p{L}\p{N}])(?![.,:/-]\p{N})/giu;

function money(written: string, whole: string, cents?: string): string {
	const dollars = Number(whole.replaceAll(",", ""));
	if (/^0\d/.test(whole)) return written;
	const c = Number(cents ?? "0");
	const centWords = `${cardinalWords(c)} ${c === 1 ? "cent" : "cents"}`;
	if (dollars === 0 && c > 0) return centWords;
	const words = `${cardinalWords(dollars)} ${dollars === 1 ? "dollar" : "dollars"}`;
	return c === 0 ? words : `${words} and ${centWords}`;
}

function time(hour: string, minutes: string | undefined, half: string): string {
	const m = Number(minutes ?? "0");
	const past =
		m === 0 ? "" : m < 10 ? ` oh ${cardinalWords(m)}` : ` ${cardinalWords(m)}`;
	return `${cardinalWords(Number(hour))}${past} ${half.toUpperCase()}M`;
}

/** The ending the day's number takes in writing ("1st", "22nd"). */
function ending(day: number): string {
	if (day >= 11 && day <= 13) return "th";
	return { 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th";
}

function date(
	written: string,
	month: string,
	dayDigits: string,
	suffix: string | undefined,
	year: string | undefined,
): string {
	const day = Number(dayDigits);
	const days = DAYS[MONTHS.indexOf(month)] ?? 0;
	if (day < 1 || day > days) return written;
	if (suffix !== undefined && suffix !== ending(day)) return written;
	// "May 5" and "March 5" may not be dates ("you may 5 ..."): they need more than that.
	if (
		suffix === undefined &&
		year === undefined &&
		(month === "May" || month === "March")
	)
		return written;
	return `${month} ${ordinalWords(day)}${year === undefined ? "" : `, ${yearWords(Number(year))}`}`;
}

function isoDate(written: string, y: string, m: string, d: string): string {
	const at = new Date(`${y}-${m}-${d}T00:00:00Z`);
	if (at.getUTCDate() !== Number(d)) return written;
	return `${MONTHS[Number(m) - 1]} ${ordinalWords(Number(d))}, ${yearWords(Number(y))}`;
}

function renderPart(text: string): string {
	return text
		.replace(ISO_DATE, (w, y, m, d) => isoDate(w, y, m, d))
		.replace(PHONE, (_w, a, b, c, d) =>
			[a ?? b, c, d].map(digitWords).join(", "),
		)
		.replace(REFERENCE, (_w, lead, digits) => lead + digitWords(digits))
		.replace(MONEY, (w, whole, cents) => money(w, whole, cents))
		.replace(TIME, (_w, h, m, half) => time(h, m, half))
		.replace(DATE, (w, month, day, suffix, year) =>
			date(w, month, day, suffix, year),
		);
}

export function renderForSpeech(written: string): string {
	let out = "";
	let at = 0;
	for (const run of written.matchAll(CARD_LIKE)) {
		out += renderPart(written.slice(at, run.index)) + run[0];
		at = run.index + run[0].length;
	}
	return out + renderPart(written.slice(at));
}
