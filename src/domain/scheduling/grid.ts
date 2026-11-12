import type { AvailabilityRules, Interval } from "./types.js";
import { addMinutes, parseHm, wallToInstant, weekdayOf } from "./zone.js";

const MS_PER_MINUTE = 60_000;

export interface WindowBounds {
	starts_at: Date;
	ends_at: Date;
}

interface Minutes {
	start: number;
	end: number;
}

function windowsFor(
	rules: AvailabilityRules,
	date: Temporal.PlainDate,
): Minutes[] {
	const day = weekdayOf(date);
	const windows: Minutes[] = [];
	for (const window of rules.weekly) {
		const start = parseHm(window.start);
		const end = parseHm(window.end);
		if (window.day === day && start !== null && end !== null)
			windows.push({ start, end });
	}
	return windows.sort((a, b) => a.start - b.start);
}

/** Opening windows of one local calendar day as instants. */
export function windowBounds(
	rules: AvailabilityRules,
	date: Temporal.PlainDate,
): WindowBounds[] {
	return windowsFor(rules, date).map((window) => ({
		starts_at: wallToInstant(rules.timezone, date, window.start).instant,
		ends_at: wallToInstant(rules.timezone, date, window.end).instant,
	}));
}

/**
 * Every slot the rules allow on one local day, before any booking, lead-time,
 * horizon or closed-date filter. Wall times that do not exist are skipped.
 */
export function gridForDate(
	rules: AvailabilityRules,
	date: Temporal.PlainDate,
): Interval[] {
	const step = rules.slot_minutes + rules.buffer_minutes;
	const slots: Interval[] = [];
	for (const window of windowsFor(rules, date)) {
		const windowEnd = wallToInstant(rules.timezone, date, window.end).instant;
		for (
			let cursor = window.start;
			cursor + rules.slot_minutes <= window.end;
			cursor += step
		) {
			const start = wallToInstant(rules.timezone, date, cursor);
			if (!start.exists) continue;
			const endsAt = addMinutes(start.instant, rules.slot_minutes);
			if (endsAt.getTime() <= windowEnd.getTime()) {
				slots.push({ starts_at: start.instant, ends_at: endsAt });
			}
		}
	}
	return slots;
}

/** Half-open overlap of `interval` with any booking widened by the buffer on both sides. */
export function overlapsBooked(
	interval: Interval,
	booked: readonly Interval[],
	bufferMinutes: number,
): boolean {
	const buffer = bufferMinutes * MS_PER_MINUTE;
	return booked.some(
		(other) =>
			interval.starts_at.getTime() < other.ends_at.getTime() + buffer &&
			interval.ends_at.getTime() > other.starts_at.getTime() - buffer,
	);
}
