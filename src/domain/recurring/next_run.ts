import {
	isValidTimezone,
	parseHm,
	wallToInstant,
	weekdayOf,
	zonedAt,
} from "../scheduling/zone.js";
import type { RoutineSchedule } from "./schedule.js";

/**
 * When a routine runs, in UTC, from its schedule and its zone (invariant 11). Pure.
 *
 * Daylight saving: a wall time that does not exist that day (the clocks went forward over it)
 * runs at the same distance after the change, so 2:30 AM on the spring-forward day is 3:30 AM; a
 * wall time that happens twice (the clocks went back) runs once, the first time. Both follow
 * Temporal's "compatible" rule (src/domain/scheduling/zone.ts).
 */

/** Far enough for any schedule here: the longest gap is a month's fifth week. */
const MAX_DAYS = 400;
/** A catch-up never counts further than this. */
export const MAX_COUNTED = 1000;

/** Whether the schedule falls on this business date. */
export function fallsOn(s: RoutineSchedule, date: Temporal.PlainDate): boolean {
	switch (s.kind) {
		case "daily":
			return true;
		case "weekly":
			return s.days.includes(weekdayOf(date));
		case "monthly_day":
			return date.day === s.day;
		case "monthly_last_day":
			return date.day === date.daysInMonth;
		case "monthly_weekday": {
			if (weekdayOf(date) !== s.weekday) return false;
			if (s.nth === "last") return date.day + 7 > date.daysInMonth;
			const index = { first: 1, second: 2, third: 3, fourth: 4 }[s.nth];
			return Math.ceil(date.day / 7) === index;
		}
	}
}

/** The first run strictly after `after`; undefined for a bad zone or time (fail closed). */
export function nextRunAfter(
	s: RoutineSchedule,
	timezone: string,
	after: Date,
): Date | undefined {
	const minute = parseHm(s.time);
	if (minute === null || !isValidTimezone(timezone)) return undefined;
	// A day earlier: a wall time late on the previous local day can still be after `after`
	// when the zone's offset moved; the strict comparison below keeps the order right.
	let date = zonedAt(after, timezone).toPlainDate().subtract({ days: 1 });
	for (let i = 0; i <= MAX_DAYS; i++) {
		if (fallsOn(s, date)) {
			const { instant } = wallToInstant(timezone, date, minute);
			if (instant.getTime() > after.getTime()) return instant;
		}
		date = date.add({ days: 1 });
	}
	return undefined;
}

/**
 * How many runs fall in [from, to]: `from` is the run that was due, `to` is now. 0 when `from` is
 * after `to`; at most MAX_COUNTED. A routine that was due and missed runs once; this says how many
 * it stands for.
 */
export function runsBetween(
	s: RoutineSchedule,
	timezone: string,
	from: Date,
	to: Date,
): number {
	if (from.getTime() > to.getTime()) return 0;
	let count = 1;
	let at = from;
	while (count < MAX_COUNTED) {
		const next = nextRunAfter(s, timezone, at);
		if (next === undefined || next.getTime() > to.getTime()) break;
		count++;
		at = next;
	}
	return count;
}
