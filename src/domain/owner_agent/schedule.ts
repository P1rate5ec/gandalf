import {
	isValidTimezone,
	parseHm,
	wallToInstant,
	weekdayOf,
	zonedAt,
} from "../scheduling/zone.js";

/** When a standing task is next due, on the business's own calendar and clock. Pure. */

export interface Repeat {
	/** 0 is Sunday, as in the business file. */
	readonly days: readonly number[];
	/** HH:MM, business time. */
	readonly time: string;
}

/** The first due instant strictly after `after`; undefined for a repeat that never comes. */
export function nextDue(
	repeat: Repeat,
	timezone: string,
	after: Date,
): Date | undefined {
	const minute = parseHm(repeat.time);
	if (
		minute === null ||
		!isValidTimezone(timezone) ||
		!repeat.days.some((day) => Number.isInteger(day) && day >= 0 && day <= 6)
	)
		return undefined;
	let date = zonedAt(after, timezone).toPlainDate();
	for (let i = 0; i <= 8; i++) {
		if (repeat.days.includes(weekdayOf(date))) {
			const { instant } = wallToInstant(timezone, date, minute);
			if (instant.getTime() > after.getTime()) return instant;
		}
		date = date.add({ days: 1 });
	}
	return undefined;
}

/** The business day `now` falls on, and whether its HH:MM has come; undefined: no valid zone. */
export function dayAndPast(
	time: string,
	timezone: string | undefined,
	now: Date,
): { day: string; past: boolean; minutes_late: number } | undefined {
	const minute = parseHm(time);
	if (minute === null || timezone === undefined || !isValidTimezone(timezone))
		return undefined;
	const date = zonedAt(now, timezone).toPlainDate();
	const { instant } = wallToInstant(timezone, date, minute);
	const late = Math.floor((now.getTime() - instant.getTime()) / 60_000);
	return { day: date.toString(), past: late >= 0, minutes_late: late };
}
