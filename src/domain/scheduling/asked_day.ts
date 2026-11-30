import { gridForDate } from "./grid.js";
import { weekdayName } from "./speech.js";
import type { AvailabilityRules } from "./types.js";
import { addLocalDays, localDateOf, weekdayOf } from "./zone.js";

/**
 * td-fix F-4: why the day a caller asked for cannot be booked, so the answer can say it once
 * ("we don't book Saturdays", "we book only 14 days ahead") before the next real openings.
 * Undefined when the day itself can be booked (it may still be full: that is not a reason).
 */
export type AskedDayReason =
	| { reason: "closed_day"; weekday: string; closed_date: boolean }
	| { reason: "beyond_window"; max_days_ahead: number };

export function askedDayReason(
	rules: AvailabilityRules,
	day: string,
	now: Date,
): AskedDayReason | undefined {
	const date = Temporal.PlainDate.from(day);
	// The window ends at now + max_days_ahead local days, at now's local time of day; judged in
	// the business timezone (invariant 11), never by UTC dates.
	const windowEnd = addLocalDays(now, rules.timezone, rules.max_days_ahead);
	const last = localDateOf(windowEnd, rules.timezone);
	const beyond = {
		reason: "beyond_window",
		max_days_ahead: rules.max_days_ahead,
	} as const;
	if (Temporal.PlainDate.compare(date, last) > 0) return beyond;
	const weekday = weekdayName(date);
	if (rules.closed_dates.includes(date.toString()))
		return { reason: "closed_day", weekday, closed_date: true };
	const open = rules.weekly.some((window) => window.day === weekdayOf(date));
	if (!open) return { reason: "closed_day", weekday, closed_date: false };
	// td-fix F-4 r2: the window's last day is inside it by date, but a slot starting after the
	// window's end cannot be booked; a day with no slot before that end is past the window.
	if (
		date.equals(last) &&
		!gridForDate(rules, date).some(
			(slot) => slot.starts_at.getTime() <= windowEnd.getTime(),
		)
	)
		return beyond;
	return undefined;
}

/** The sentence said before the openings; fixed words, the weekday or the number only. */
export function describeAskedDay(asked: AskedDayReason): string {
	if (asked.reason === "beyond_window") {
		const days = asked.max_days_ahead === 1 ? "day" : "days";
		return `We book visits only up to ${asked.max_days_ahead} ${days} ahead.`;
	}
	return asked.closed_date
		? `We're closed that ${asked.weekday}.`
		: `We don't book visits on ${asked.weekday}s.`;
}
