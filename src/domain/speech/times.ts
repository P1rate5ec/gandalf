import { ANY_DAY, MONTH, NOT_WORD } from "./calendar_words.js";
import { textBefore } from "./evidence.js";
import { cardinalWords, underHundred } from "./number_words.js";
import type { SpeechOptions } from "./options.js";
import {
	endsClean,
	isWordChar,
	keepsFullStop,
	type Renderer,
	type ScanContext,
	said,
	startsClean,
	untouched,
} from "./scan_support.js";

/**
 * Clock times. The function says the time it is given: there is no timezone arithmetic here.
 *
 * 12-hour speech (the default): "10:30 AM" is "ten thirty in the morning", "14:00" is "two in
 * the afternoon", "12:00 PM" is "twelve noon". Where each part of the day begins comes from
 * options (`dayParts`).
 *
 * A written "d:dd" is a time only on evidence (SPR-15): a meridiem (any case), "at", "by",
 * "from", "until", "before", "after" or "around" just before it, a weekday or date beside it,
 * a leading zero ("09:05"), "noon" or "midnight" after it, or a list or range continuing from
 * a time ("at 9:00 or 10:00"). Never right after scale, ratio, score, mix, odds, slope or
 * pitch, nor just before them. Otherwise it is left as written with a note.
 *
 * A time without AM or PM is 24-hour notation when its hour is 0 or above 12, when it has a
 * leading zero, or when the text writes any time with a leading zero (SPR-20); otherwise no
 * half of the day is invented. "5-9 PM" (one meridiem for two hours) is left as written:
 * "five to nine" is also a time (SPR-18).
 */

const MERIDIEM = String.raw`(?:[ap]\.m\.|[ap]m)`;
const TIME = new RegExp(
	String.raw`^(\d{1,2})(?::(\d{2}))?(:\d{2})?( ?${MERIDIEM})?`,
	"i",
);
const NOON_OR_MIDNIGHT = /^ (noon|midnight)(?![\p{L}\p{N}])/u;
const HOUR_RANGE_ONE_MERIDIEM = new RegExp(
	String.raw`^\d{1,2}(?::\d{2})? ?[-–—] ?\d{1,2}(?::\d{2})? ?${MERIDIEM}(?![\p{L}\p{N}])`,
	"iu",
);
const NOT_A_TIME = "scale|ratio|score|mix|odds|slope|pitch";
const NOT_A_TIME_BEFORE = new RegExp(
	String.raw`\b(?:${NOT_A_TIME})(?:\s+(?:is|was|of|at))?\s*[:=]?\s*$`,
	"i",
);
const NOT_A_TIME_AFTER = new RegExp(
	String.raw`^ ?(?:${NOT_A_TIME})(?![\p{L}\p{N}])`,
	"iu",
);
const TIME_WORD_BEFORE = /\b(?:at|by|from|until|before|after|around)\s$/i;
const DAY_BEFORE = new RegExp(`(?<![\\p{L}\\p{N}])${ANY_DAY}\\.?,? $`, "u");
const DAY_OR_DATE_AFTER = new RegExp(
	`^,? (?:on )?(?:${ANY_DAY}${NOT_WORD}|${MONTH} \\d)`,
	"u",
);
/** What may stand between a time and the next one of a list or range. */
const LIST_JOIN =
	/^(?:,? (?:or|and|to|through|thru|until|till) |, | ?[-–—] ?)$/;
const BESIDE_DATE = /^(?:,? |, at )$/;
/** A time written with a leading zero anywhere in the text: the text uses 24-hour notation. */
const LEADING_ZERO_TIME = /(?<![\d:.,])0\d:[0-5]\d(?![\d:])/;

/** The part of the day for an hour from 0 to 23, with the boundaries from options. */
function dayPart(hour: number, parts: SpeechOptions["dayParts"]): string {
	if (hour < parts.morningFrom) return "at night";
	if (hour < 12) return "in the morning";
	if (hour < parts.eveningFrom) return "in the afternoon";
	if (hour < parts.nightFrom) return "in the evening";
	return "at night";
}

/** "ten", "ten oh five", "ten thirty": the clock face without the half of the day. */
function face(hour: number, minute: number): string {
	const hourWords = cardinalWords(hour);
	if (minute === 0) return hourWords;
	return minute < 10
		? `${hourWords} oh ${underHundred(minute)}`
		: `${hourWords} ${underHundred(minute)}`;
}

function twelveHour(
	ctx: ScanContext,
	hour: number,
	minute: number,
	hour24: number | undefined,
): string {
	if (hour24 === undefined)
		return minute === 0 ? `${cardinalWords(hour)} o'clock` : face(hour, minute);
	if (minute === 0 && hour24 === 0) return "twelve midnight";
	if (minute === 0 && hour24 === 12) return "twelve noon";
	const clock = face(hour24 % 12 === 0 ? 12 : hour24 % 12, minute);
	if (ctx.options.meridiemStyle === "letters")
		return `${clock} ${hour24 < 12 ? "A M" : "P M"}`;
	return `${clock} ${dayPart(hour24, ctx.options.dayParts)}`;
}

function twentyFourHour(hour: number, minute: number): string {
	if (hour === 0 && minute === 0) return "midnight";
	return minute === 0 ? `${cardinalWords(hour)} hundred` : face(hour, minute);
}

function writesTwentyFourHour(ctx: ScanContext): boolean {
	ctx.facts.twentyFourHour ??= LEADING_ZERO_TIME.test(ctx.text);
	return ctx.facts.twentyFourHour;
}

/** True when the words around an unmarked "d:dd" at [at, end) show that it is a time. */
function timeEvidence(ctx: ScanContext, at: number, end: number): boolean {
	const before = textBefore(ctx, at, 16);
	if (TIME_WORD_BEFORE.test(before) || DAY_BEFORE.test(before)) return true;
	if (DAY_OR_DATE_AFTER.test(ctx.text.slice(end, end + 20))) return true;
	const fromDate = ctx.lastDateEnd >= 0 && at - ctx.lastDateEnd <= 5;
	if (fromDate && BESIDE_DATE.test(ctx.text.slice(ctx.lastDateEnd, at)))
		return true;
	const fromTime = ctx.lastTimeEnd >= 0 && at - ctx.lastTimeEnd <= 10;
	return fromTime && LIST_JOIN.test(ctx.text.slice(ctx.lastTimeEnd, at));
}

/** "10:30 AM", "10am", "10:30 a.m.", "at 14:00", "Tuesday 9:30", "12:00 noon". */
export const timeAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const range = HOUR_RANGE_ONE_MERIDIEM.exec(window);
	if (range !== null)
		return untouched(
			ctx,
			at,
			at + range[0].length,
			"left_alone",
			'an hour range with one meridiem: "five to nine" is also a time',
		);
	const match = TIME.exec(window);
	if (match === null) return undefined;
	const [, hourDigits = "", minuteDigits, seconds, meridiemRaw] = match;
	if (minuteDigits === undefined && meridiemRaw === undefined) return undefined;
	let end = at + match[0].length;
	if (
		meridiemRaw === undefined
			? !endsClean(ctx.text, end)
			: isWordChar(ctx.text[end])
	)
		return undefined;
	if (seconds !== undefined)
		return untouched(ctx, at, end, "left_alone", "a time with seconds");
	if (
		NOT_A_TIME_BEFORE.test(textBefore(ctx, at, 24)) ||
		NOT_A_TIME_AFTER.test(ctx.text.slice(end, end + 8))
	)
		return untouched(ctx, at, end, "left_alone", "a ratio, scale or score");
	const hour = Number(hourDigits);
	const minute = Number(minuteDigits ?? "0");
	const meridiem = meridiemRaw?.replace(/[ .]/g, "").toLowerCase();
	const valid =
		minute <= 59 &&
		(meridiem === undefined ? hour <= 23 : hour >= 1 && hour <= 12);
	if (!valid)
		return untouched(ctx, at, end, "invalid_value", "not a time of day");
	let hour24: number | undefined;
	if (meridiem !== undefined) {
		hour24 = (hour % 12) + (meridiem === "pm" ? 12 : 0);
	} else {
		const leadingZero = hourDigits.length === 2 && hourDigits.startsWith("0");
		// "12:00 noon" and "12:00 midnight" name the half of the day themselves.
		const named =
			hour === 12 && minute === 0
				? NOON_OR_MIDNIGHT.exec(ctx.text.slice(end, end + 10))
				: null;
		if (named === null && !leadingZero && !timeEvidence(ctx, at, end))
			return untouched(
				ctx,
				at,
				end,
				"left_alone",
				"no sign that this is a time (it may be a ratio or a score)",
			);
		if (named !== null) {
			end += named[0].length;
			hour24 = named[1] === "noon" ? 12 : 0;
		} else if (
			hour === 0 ||
			hour > 12 ||
			leadingZero ||
			writesTwentyFourHour(ctx)
		)
			hour24 = hour;
	}
	const spoken =
		ctx.options.clockStyle === "24h"
			? twentyFourHour(hour24 ?? hour, minute)
			: twelveHour(ctx, hour, minute, hour24);
	// "a.m." ends in its own full stop, which may also end the sentence.
	const fullStop =
		meridiemRaw?.endsWith(".") === true && keepsFullStop(ctx.text, end);
	return said("time", end, fullStop ? `${spoken}.` : spoken);
};
