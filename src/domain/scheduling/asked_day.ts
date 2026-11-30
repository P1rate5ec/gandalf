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
	const last = localDateOf(
		addLocalDays(now, rules.timezone, rules.max_days_ahead),
		rules.timezone,
	);
	if (Temporal.PlainDate.compare(date, last) > 0)
		return { reason: "beyond_window", max_days_ahead: rules.max_days_ahead };
	const weekday = weekdayName(date);
	if (rules.closed_dates.includes(date.toString()))
		return { reason: "closed_day", weekday, closed_date: true };
	const open = rules.weekly.some((window) => window.day === weekdayOf(date));
	if (!open) return { reason: "closed_day", weekday, closed_date: false };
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
