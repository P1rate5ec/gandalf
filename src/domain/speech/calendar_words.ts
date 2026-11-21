/**
 * Month and weekday names shared by the date, time and sentence-stop rules. The regular
 * expression sources here are plain alternations, joined into larger patterns elsewhere.
 */

export const MONTHS = [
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
] as const;
export const MONTH_KEYS = [
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
] as const;
export const WEEKDAYS: ReadonlyMap<string, string> = new Map([
	["mon", "Monday"],
	["tue", "Tuesday"],
	["wed", "Wednesday"],
	["thu", "Thursday"],
	["fri", "Friday"],
	["sat", "Saturday"],
	["sun", "Sunday"],
]);

export const MONTH_NAME =
	"January|February|March|April|May|June|July|August|September|October|November|December";
export const MONTH_SHORT = "Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec";
export const MONTH = `(${MONTH_NAME}|(?:${MONTH_SHORT})\\.?)`;
export const DAY_NAME =
	"Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday";
export const DAY_SHORT = "Mon|Tues|Tue|Wed|Thurs|Thur|Thu|Fri|Sat|Sun";
export const ANY_DAY = `(?:${DAY_NAME}|${DAY_SHORT})`;
export const NOT_WORD = String.raw`(?![\p{L}\p{N}])`;

/** A weekday or a month name (or its abbreviation) as a whole word at the start. */
export const CALENDAR_WORD_AHEAD = new RegExp(
	`^(?:${ANY_DAY}|${MONTH_NAME}|${MONTH_SHORT})\\.?${NOT_WORD}`,
	"u",
);
