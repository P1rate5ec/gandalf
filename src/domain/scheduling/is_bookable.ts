import { err, ok, type Result } from "../shared/result.js";
import { gridForDate, overlapsBooked, windowBounds } from "./grid.js";
import type { AvailabilityRules, BookableError, Interval } from "./types.js";
import { addLocalDays, addMinutes, localDateOf } from "./zone.js";

function reject(
	code: BookableError["code"],
	message: string,
): Result<never, BookableError> {
	return err({ code, message });
}

/** Re-validates a slot the model asks to book. Checks run in a fixed order so the reason is stable. */
export function isBookableSlot(
	rules: AvailabilityRules,
	interval: Interval,
	booked: readonly Interval[],
	now: Date,
): Result<Interval, BookableError> {
	const start = interval.starts_at.getTime();
	const end = interval.ends_at.getTime();
	if (!(start < end))
		return reject("misaligned", "The slot must end after it starts.");
	const date = localDateOf(interval.starts_at, rules.timezone);
	if (rules.closed_dates.includes(date.toString())) {
		return reject("closed_date", "We are closed that day.");
	}
	const insideWindow = windowBounds(rules, date).some(
		(window) =>
			window.starts_at.getTime() <= start && end <= window.ends_at.getTime(),
	);
	if (!insideWindow)
		return reject("outside_hours", "That time is outside business hours.");
	const onGrid = gridForDate(rules, date).some(
		(slot) =>
			slot.starts_at.getTime() === start && slot.ends_at.getTime() === end,
	);
	if (!onGrid)
		return reject("misaligned", "That is not one of the offered slot times.");
	if (start < addMinutes(now, rules.min_lead_minutes).getTime()) {
		return reject("too_soon", "That time is too soon to book.");
	}
	if (
		start > addLocalDays(now, rules.timezone, rules.max_days_ahead).getTime()
	) {
		return reject("too_far", "That time is too far ahead to book.");
	}
	if (overlapsBooked(interval, booked, rules.buffer_minutes)) {
		return reject("overlaps", "That time conflicts with another booking.");
	}
	return ok(interval);
}
