import { gridForDate, overlapsBooked } from "./grid.js";
import { formatSlotForSpeech } from "./speech.js";
import type { AvailabilityRules, Interval, Slot, TimeRange } from "./types.js";
import { addLocalDays, addMinutes, localDateOf } from "./zone.js";

/**
 * Proposes bookable slots with start in [range.from, range.to), ascending.
 * The database, not this function, enforces no-overlap at write time.
 */
export function generateSlots(
	rules: AvailabilityRules,
	range: TimeRange,
	booked: readonly Interval[],
	now: Date,
	limit?: number,
): Slot[] {
	const max = limit ?? Number.POSITIVE_INFINITY;
	if (max <= 0 || range.to.getTime() <= range.from.getTime()) return [];
	const earliest = addMinutes(now, rules.min_lead_minutes).getTime();
	const latest = addLocalDays(
		now,
		rules.timezone,
		rules.max_days_ahead,
	).getTime();
	const closed = new Set(rules.closed_dates);
	const firstDate = maxDate(
		localDateOf(range.from, rules.timezone),
		localDateOf(now, rules.timezone),
	);
	const lastDate = minDate(
		localDateOf(new Date(range.to.getTime() - 1), rules.timezone),
		localDateOf(new Date(latest), rules.timezone),
	);
	const slots: Slot[] = [];
	for (
		let date = firstDate;
		Temporal.PlainDate.compare(date, lastDate) <= 0;
		date = date.add({ days: 1 })
	) {
		if (closed.has(date.toString())) continue;
		for (const candidate of gridForDate(rules, date)) {
			const start = candidate.starts_at.getTime();
			if (start < range.from.getTime() || start >= range.to.getTime()) continue;
			if (start < earliest || start > latest) continue;
			if (overlapsBooked(candidate, booked, rules.buffer_minutes)) continue;
			slots.push({
				...candidate,
				local_label: formatSlotForSpeech(candidate, rules.timezone, now),
			});
		}
	}
	slots.sort((a, b) => a.starts_at.getTime() - b.starts_at.getTime());
	return slots.slice(0, max);
}

function maxDate(
	a: Temporal.PlainDate,
	b: Temporal.PlainDate,
): Temporal.PlainDate {
	return Temporal.PlainDate.compare(a, b) >= 0 ? a : b;
}

function minDate(
	a: Temporal.PlainDate,
	b: Temporal.PlainDate,
): Temporal.PlainDate {
	return Temporal.PlainDate.compare(a, b) <= 0 ? a : b;
}
