import {
	ANY_DAY,
	DAY_NAME,
	DAY_SHORT,
	MONTH,
	MONTH_KEYS,
	MONTH_NAME,
	MONTH_SHORT,
	MONTHS,
	NOT_WORD,
	WEEKDAYS,
} from "./calendar_words.js";
import { textBefore } from "./evidence.js";
import { ordinalWords, yearWords } from "./number_words.js";
import {
	endsClean,
	type Found,
	isLastInText,
	keepsFullStop,
	type Renderer,
	type ScanContext,
	said,
	startsClean,
	untouched,
} from "./scan_support.js";

/**
 * Dates. A month name with a day, an ISO date, and weekday or month abbreviations where a
 * date stands next to them. A numeric date ("11/21") is said only when options state the
 * day-month order, and without a year only after a word that announces a date ("on 11/21")
 * and before what a date allows (the end, a mark, "at", "from" or a weekday), because "1/2"
 * and "5/8" are also fractions (SPR-8). A date that does not exist is left as written with a
 * note in every form (SPR-7). Nothing here computes a weekday or shifts a timezone.
 */

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

const MONTH_FIRST = new RegExp(
	`^(?:(${DAY_NAME}|(?:${DAY_SHORT})\\.?)(,?) )?${MONTH} (\\d{1,2})(st|nd|rd|th)?${NOT_WORD}(?:(, | )(\\d{4})${NOT_WORD})?`,
	"u",
);
const MONTH_AND_YEAR = new RegExp(`^${MONTH} (\\d{4})${NOT_WORD}`, "u");
const DAY_FIRST = new RegExp(
	`^(\\d{1,2})(st|nd|rd|th)? (?:of )?${MONTH}${NOT_WORD}(?:(, | )(\\d{4})${NOT_WORD})?`,
	"u",
);
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?![\dT])/;
const NUMERIC = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/;
const SHORT_DAY = new RegExp(`^(${DAY_SHORT})(\\.)?${NOT_WORD}`, "u");
/** What may follow a weekday abbreviation for it to be one: a range, a list, a date or a time. */
const AFTER_SHORT_DAY = new RegExp(
	`^(?: ?[\u2013\u2014-] ?${ANY_DAY}|, ${ANY_DAY}|,? (?:\\d|at (?:\\d|noon|midnight)|(?:and|or|to|through|thru) ${ANY_DAY}|(?:${MONTH_NAME}|${MONTH_SHORT})))`,
	"u",
);
/** Or what may come before it: another weekday joined by a dash, a comma or a joining word. */
const BEFORE_SHORT_DAY = new RegExp(
	`${ANY_DAY}\\.?(?: ?[–—-] ?|,? (?:and|or|to|through|thru) |, )$`,
	"u",
);
/** Words after which "11/21" can only be a date. */
const ANNOUNCES_DATE = new RegExp(
	`(?:\\b(?:on|until|starting|due)|${ANY_DAY}\\.?,?) $`,
	"iu",
);

/** What may follow a yearless numeric date: the end, a mark, "at", "from" or a weekday. */
const AFTER_YEARLESS_DATE = new RegExp(
	`^(?:[.,;:!?)\\]]|,? (?:at|from)${NOT_WORD}|,? \\(?(?:on )?${ANY_DAY}${NOT_WORD})`,
	"u",
);
const THE_BEFORE = /(?:^|[^\p{L}\p{N}])the $/iu;

const ANNOUNCES_MAY =
	/\b(?:on|by|until|before|after|since|from|of|for|to|through|starting|due) $/iu;

const monthIndex = (written: string): number =>
	(MONTH_KEYS as readonly string[]).indexOf(written.slice(0, 3).toLowerCase());
const weekdayName = (written: string): string =>
	WEEKDAYS.get(written.slice(0, 3).toLowerCase()) ?? written;
const notADate = (ctx: ScanContext, at: number, end: number) =>
	untouched(ctx, at, end, "invalid_value", "not a calendar date");

function isLeapYear(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** True for a day that exists; February 29th needs a leap year when the year is known. */
function isRealDay(
	month: number,
	day: number,
	year: number | undefined,
): boolean {
	const limit = DAYS_IN_MONTH[month];
	if (limit === undefined || day < 1 || day > limit) return false;
	return !(
		month === 1 &&
		day === 29 &&
		year !== undefined &&
		!isLeapYear(year)
	);
}

const isSpokenYear = (year: number) => year >= 1000 && year <= 2999;
/** A year after a bare space is taken only from this range ("May 5 2000 posts" is not a date). */
const isNearYear = (year: number) => year >= 1900 && year <= 2099;

/** The date in words. Day first, it starts "the ...", unless the text already says "the" (SPR-11). */
function dateWords(
	ctx: ScanContext,
	at: number,
	month: number,
	day: number,
	year: number | undefined,
	dayFirst: boolean,
): string {
	const name = MONTHS[month] ?? "";
	const dayWords = ordinalWords(day);
	const article = THE_BEFORE.test(textBefore(ctx, at, 5)) ? "" : "the ";
	const date = dayFirst
		? `${article}${dayWords} of ${name}`
		: `${name} ${dayWords}`;
	return year === undefined ? date : `${date}, ${yearWords(year)}`;
}

/** Takes the optional year of a match: returns the year and how many characters it used. */
function yearPart(
	joiner: string | undefined,
	digits: string | undefined,
): { year: number | undefined; length: number } {
	if (joiner === undefined || digits === undefined)
		return { year: undefined, length: 0 };
	const year = Number(digits);
	const taken = joiner === ", " ? isSpokenYear(year) : isNearYear(year);
	return taken
		? { year, length: joiner.length + digits.length }
		: { year: undefined, length: 0 };
}

/** "Tuesday, November 17th, 2027", "Nov. 17", "Mon, Nov 17", "November 2026". */
export const monthFirstDateAt: Renderer = (ctx, at, window) => {
	const match = MONTH_FIRST.exec(window);
	if (match === null) {
		const monthYear = MONTH_AND_YEAR.exec(window);
		if (monthYear === null) return undefined;
		const year = Number(monthYear[2]);
		const month = monthIndex(monthYear[1] ?? "");
		const end = at + monthYear[0].length;
		if (!isNearYear(year) || !endsClean(ctx.text, end)) return undefined;
		return said("date", end, `${MONTHS[month] ?? ""} ${yearWords(year)}`);
	}
	const [
		,
		weekday,
		comma,
		monthWritten = "",
		dayDigits = "",
		,
		joiner,
		yearDigits,
	] = match;
	const { year, length } = yearPart(joiner, yearDigits);
	const month = monthIndex(monthWritten);
	const day = Number(dayDigits);
	const end =
		at +
		match[0].length -
		((joiner ?? "").length + (yearDigits ?? "").length) +
		length;
	if (!endsClean(ctx.text, end)) return undefined;
	// "May 5 people come": "May" is also a word, so a bare "May 5" needs a sign that it is a date.
	if (
		monthWritten === "May" &&
		weekday === undefined &&
		year === undefined &&
		match[5] === undefined &&
		!ANNOUNCES_MAY.test(textBefore(ctx, at, 12)) &&
		!/^(?:$|[.,;:!?)]| at )/.test(ctx.text.slice(end, end + 4))
	)
		return undefined;
	if (!isRealDay(month, day, year)) return notADate(ctx, at, end);
	const lead =
		weekday === undefined ? "" : `${weekdayName(weekday)}${comma ?? ""} `;
	return said("date", end, lead + dateWords(ctx, at, month, day, year, false));
};

/** "17 November 2026", "17th of November". */
export const dayFirstDateAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = DAY_FIRST.exec(window);
	if (match === null) return undefined;
	const [, dayDigits = "", , monthWritten = "", joiner, yearDigits] = match;
	const { year, length } = yearPart(joiner, yearDigits);
	const month = monthIndex(monthWritten);
	const end =
		at +
		match[0].length -
		((joiner ?? "").length + (yearDigits ?? "").length) +
		length;
	if (!endsClean(ctx.text, end)) return undefined;
	if (!isRealDay(month, Number(dayDigits), year)) return notADate(ctx, at, end);
	const spoken = dateWords(ctx, at, month, Number(dayDigits), year, true);
	// The month abbreviation's own full stop ("17 Nov.") follows the usual rule.
	const fullStop =
		monthWritten.endsWith(".") && length === 0 && keepsFullStop(ctx.text, end);
	return said("date", end, fullStop ? `${spoken}.` : spoken);
};

/** "2026-11-21": unambiguous, so always said. */
export const isoDateAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = ISO.exec(window);
	if (match === null) return undefined;
	const end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const year = Number(match[1]);
	const month = Number(match[2]) - 1;
	const day = Number(match[3]);
	if (!isSpokenYear(year) || !isRealDay(month, day, year))
		return notADate(ctx, at, end);
	return said(
		"date",
		end,
		dateWords(ctx, at, month, day, year, ctx.options.dateOrder === "day_month"),
	);
};

/** "11/21", "11/21/2026": said only when options state which number is the month. */
export const numericDateAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = NUMERIC.exec(window);
	if (match === null) return undefined;
	const end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const leave = (
		kind: "ambiguous_date" | "left_alone" | "invalid_value",
		why: string,
	) => untouched(ctx, at, end, kind, why);
	const order = ctx.options.dateOrder;
	if (order === "unspecified")
		return leave("ambiguous_date", "options do not state the day-month order");
	const [, first = "", second = "", yearDigits] = match;
	if (yearDigits?.length === 2)
		return leave("left_alone", "a two-digit year: the century is not guessed");
	if (
		yearDigits === undefined &&
		(!ANNOUNCES_DATE.test(textBefore(ctx, at, 12)) ||
			!(
				isLastInText(ctx.text, end) ||
				AFTER_YEARLESS_DATE.test(ctx.text.slice(end, end + 16))
			))
	)
		return leave("left_alone", "may be a fraction or a ratio, not a date");
	const month = Number(order === "month_day" ? first : second) - 1;
	const day = Number(order === "month_day" ? second : first);
	const year = yearDigits === undefined ? undefined : Number(yearDigits);
	if (
		(year !== undefined && !isSpokenYear(year)) ||
		!isRealDay(month, day, year)
	)
		return leave(
			"invalid_value",
			"not a calendar date in the configured order",
		);
	return said(
		"date",
		end,
		dateWords(ctx, at, month, day, year, order === "day_month"),
	);
};

/**
 * "Mon", "Tues.", "Sat": expanded only where it can be nothing but a weekday (a full stop
 * after it, or a range, a list, a date or a time next to it). "Sat down" is left alone.
 */
export function shortWeekdayAt(
	ctx: ScanContext,
	at: number,
	window: string,
): Found | undefined {
	const match = SHORT_DAY.exec(window);
	if (match === null) return undefined;
	const [whole, written = "", fullStop] = match;
	const decided =
		fullStop !== undefined ||
		AFTER_SHORT_DAY.test(window.slice(whole.length)) ||
		BEFORE_SHORT_DAY.test(ctx.text.slice(Math.max(0, at - 24), at));
	if (!decided) return undefined;
	const end = at + whole.length;
	const name = weekdayName(written);
	const keep = fullStop !== undefined && keepsFullStop(ctx.text, end);
	return said("date", end, keep ? `${name}.` : name);
}

const ENDS_WITH_DAY = new RegExp(`(?<![\\p{L}\\p{N}])${ANY_DAY}\\.?$`, "u");
const STARTS_WITH_DAY = new RegExp(`^${ANY_DAY}${NOT_WORD}`, "u");

/** True when a weekday (name or abbreviation) ends just before `at`. */
export function weekdayEndsAt(ctx: ScanContext, at: number): boolean {
	return ENDS_WITH_DAY.test(ctx.text.slice(Math.max(0, at - 12), at));
}

/** True when a weekday (name or abbreviation) starts the window. */
export function weekdayStartsAt(window: string): boolean {
	return STARTS_WITH_DAY.test(window);
}
