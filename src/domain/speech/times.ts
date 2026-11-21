import { cardinalWords, underHundred } from "./number_words.js";
import {
	endsClean,
	isWordChar,
	keepsFullStop,
	type Renderer,
	said,
	startsClean,
	untouched,
} from "./scan_support.js";

/**
 * Clock times. The function says the time it is given: there is no timezone arithmetic here.
 *
 * 12-hour speech (the default): "10:30 AM" is "ten thirty in the morning", "14:00" is "two in
 * the afternoon", "12:00 PM" is "twelve noon". A time written without AM or PM whose hour
 * could be either ("9:30") is said with no half of the day: none is invented. A leading zero
 * ("09:05") or an hour of 0 or above 12 is 24-hour notation, so its half of the day is known.
 */

const TIME =
	/^(\d{1,2})(?::(\d{2}))?(:\d{2})?( ?(?:[ap]\.m\.|[AP]\.M\.|[ap]m|[AP]M))?/;
const NOON_OR_MIDNIGHT = /^ (noon|midnight)(?![\p{L}\p{N}])/u;

/** The part of the day for an hour from 0 to 23. */
function dayPart(hour: number): string {
	if (hour === 0) return "at night";
	if (hour < 12) return "in the morning";
	if (hour < 17) return "in the afternoon";
	if (hour < 21) return "in the evening";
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
	hour: number,
	minute: number,
	hour24: number | undefined,
	letters: boolean,
): string {
	if (hour24 === undefined)
		return minute === 0 ? `${cardinalWords(hour)} o'clock` : face(hour, minute);
	if (minute === 0 && hour24 === 0) return "twelve midnight";
	if (minute === 0 && hour24 === 12) return "twelve noon";
	const clock = face(hour24 % 12 === 0 ? 12 : hour24 % 12, minute);
	if (letters) return `${clock} ${hour24 < 12 ? "A M" : "P M"}`;
	return `${clock} ${dayPart(hour24)}`;
}

function twentyFourHour(hour: number, minute: number): string {
	if (hour === 0 && minute === 0) return "midnight";
	return minute === 0 ? `${cardinalWords(hour)} hundred` : face(hour, minute);
}

/** "10:30 AM", "10am", "10:30 a.m.", "14:00", "9:30", "12:00 noon". */
export const timeAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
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
	const hour = Number(hourDigits);
	const minute = Number(minuteDigits ?? "0");
	const meridiem = meridiemRaw?.replace(/[ .]/g, "").toLowerCase();
	const valid =
		minute <= 59 &&
		(meridiem === undefined ? hour <= 23 : hour >= 1 && hour <= 12);
	if (!valid)
		return untouched(ctx, at, end, "invalid_value", "not a time of day");
	let hour24: number | undefined;
	if (meridiem !== undefined)
		hour24 = (hour % 12) + (meridiem === "pm" ? 12 : 0);
	else if (
		hour === 0 ||
		hour > 12 ||
		(hourDigits.length === 2 && hourDigits.startsWith("0"))
	)
		hour24 = hour;
	// "12:00 noon" and "12:00 midnight" name the half of the day themselves.
	const named =
		meridiem === undefined && hour === 12 && minute === 0
			? NOON_OR_MIDNIGHT.exec(ctx.text.slice(end, end + 10))
			: null;
	if (named !== null) {
		end += named[0].length;
		hour24 = named[1] === "noon" ? 12 : 0;
	}
	const spoken =
		ctx.options.clockStyle === "24h"
			? twentyFourHour(hour24 ?? hour, minute)
			: twelveHour(
					hour,
					minute,
					hour24,
					ctx.options.meridiemStyle === "letters",
				);
	// "a.m." ends in its own full stop, which may also end the sentence.
	const fullStop =
		meridiemRaw?.endsWith(".") === true && keepsFullStop(ctx.text, end);
	return said("time", end, fullStop ? `${spoken}.` : spoken);
};
