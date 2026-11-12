import { err, ok, type Result } from "../shared/result.js";
import type { AvailabilityRules, RulesError } from "./types.js";
import { isValidTimezone, parseHm } from "./zone.js";

const MAX_SLOT_MINUTES = 1440;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function fail(
	code: RulesError["code"],
	message: string,
): Result<never, RulesError> {
	return err({ code, message });
}

function isValidCalendarDate(value: string): boolean {
	if (!DATE_PATTERN.test(value)) return false;
	try {
		Temporal.PlainDate.from(value, { overflow: "reject" });
		return true;
	} catch {
		return false;
	}
}

function isNonNegativeInteger(value: number): boolean {
	return Number.isInteger(value) && value >= 0;
}

/** Checks availability rules; no rules or no valid timezone means no self-service booking. */
export function validateRules(
	rules: AvailabilityRules,
): Result<AvailabilityRules, RulesError> {
	if (!isValidTimezone(rules.timezone)) {
		return fail("invalid_timezone", `Unknown timezone "${rules.timezone}".`);
	}
	if (
		!Number.isInteger(rules.slot_minutes) ||
		rules.slot_minutes < 1 ||
		rules.slot_minutes > MAX_SLOT_MINUTES
	) {
		return fail(
			"invalid_slot_minutes",
			"slot_minutes must be a whole number from 1 to 1440.",
		);
	}
	if (!isNonNegativeInteger(rules.buffer_minutes)) {
		return fail(
			"invalid_setting",
			"buffer_minutes must be a whole number of 0 or more.",
		);
	}
	if (!isNonNegativeInteger(rules.min_lead_minutes)) {
		return fail(
			"invalid_setting",
			"min_lead_minutes must be a whole number of 0 or more.",
		);
	}
	if (!Number.isInteger(rules.max_days_ahead) || rules.max_days_ahead < 1) {
		return fail(
			"invalid_setting",
			"max_days_ahead must be a whole number of 1 or more.",
		);
	}
	const byDay = new Map<number, { start: number; end: number }[]>();
	for (const window of rules.weekly) {
		const start = parseHm(window.start);
		const end = parseHm(window.end);
		if (!Number.isInteger(window.day) || window.day < 0 || window.day > 6) {
			return fail(
				"invalid_window",
				`Day ${window.day} is not 0 (Sunday) to 6 (Saturday).`,
			);
		}
		if (start === null || end === null) {
			return fail(
				"invalid_window",
				`Window ${window.start}-${window.end} is not HH:MM.`,
			);
		}
		if (start >= end) {
			return fail(
				"invalid_window",
				`Window ${window.start}-${window.end} must start before it ends.`,
			);
		}
		if (end - start < rules.slot_minutes) {
			return fail(
				"invalid_window",
				`Window ${window.start}-${window.end} is shorter than one slot.`,
			);
		}
		byDay.set(window.day, [...(byDay.get(window.day) ?? []), { start, end }]);
	}
	for (const [day, windows] of byDay) {
		const sorted = [...windows].sort((a, b) => a.start - b.start);
		for (let index = 1; index < sorted.length; index++) {
			const previous = sorted[index - 1];
			const current = sorted[index];
			if (
				previous !== undefined &&
				current !== undefined &&
				current.start < previous.end
			) {
				return fail("overlapping_windows", `Windows overlap on day ${day}.`);
			}
		}
	}
	for (const date of rules.closed_dates) {
		if (!isValidCalendarDate(date)) {
			return fail("invalid_date", `"${date}" is not a YYYY-MM-DD date.`);
		}
	}
	return ok(rules);
}
