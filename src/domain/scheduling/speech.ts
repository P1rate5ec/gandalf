import type { Interval, Slot } from "./types.js";
import { zonedAt } from "./zone.js";

const WEEKDAYS = [
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
	"Sunday",
] as const;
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
] as const;
const DEFAULT_MAX_OPTIONS = 3;

/** The weekday's English name, e.g. "Saturday". */
export function weekdayName(date: Temporal.PlainDate): string {
	return WEEKDAYS[date.dayOfWeek - 1] ?? "";
}

function ordinal(day: number): string {
	const lastTwo = day % 100;
	if (lastTwo >= 11 && lastTwo <= 13) return `${day}th`;
	switch (day % 10) {
		case 1:
			return `${day}st`;
		case 2:
			return `${day}nd`;
		case 3:
			return `${day}rd`;
		default:
			return `${day}th`;
	}
}

/** en-US, e.g. "Tuesday, November 17th at 10:30 AM"; the year appears only when it differs from now's. */
export function formatSlotForSpeech(
	slot: Interval,
	timezone: string,
	now: Date,
): string {
	const local = zonedAt(slot.starts_at, timezone);
	const weekday = WEEKDAYS[local.dayOfWeek - 1] ?? "";
	const month = MONTHS[local.month - 1] ?? "";
	const year =
		local.year === zonedAt(now, timezone).year ? "" : `, ${local.year}`;
	const hour12 = local.hour % 12 === 0 ? 12 : local.hour % 12;
	const period = local.hour < 12 ? "AM" : "PM";
	const minute = String(local.minute).padStart(2, "0");
	return `${weekday}, ${month} ${ordinal(local.day)}${year} at ${hour12}:${minute} ${period}`;
}

/** Short speakable list of the first few options. */
export function describeAvailability(
	slots: readonly Slot[],
	timezone: string,
	now: Date,
	max = DEFAULT_MAX_OPTIONS,
): string {
	const options = slots
		.slice(0, Math.max(0, max))
		.map((slot) => formatSlotForSpeech(slot, timezone, now));
	const [first, second] = options;
	if (first === undefined) return "I don't have any openings right now.";
	if (second === undefined) return `The next opening is ${first}.`;
	if (options.length === 2)
		return `The next openings are ${first} and ${second}.`;
	const last = options[options.length - 1];
	return `The next openings are ${options.slice(0, -1).join(", ")}, and ${last}.`;
}
