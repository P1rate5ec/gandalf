import type { AvailabilityRules } from "../../../src/domain/scheduling/index.js";

export const NEW_YORK = "America/New_York";

/** Mon-Fri 09:00-12:00, 60 minute slots, no buffer, generous horizon, New York. */
export function makeRules(
	overrides: Partial<AvailabilityRules> = {},
): AvailabilityRules {
	return {
		timezone: NEW_YORK,
		weekly: [1, 2, 3, 4, 5].map((day) => ({
			day,
			start: "09:00",
			end: "12:00",
		})),
		slot_minutes: 60,
		buffer_minutes: 0,
		min_lead_minutes: 0,
		max_days_ahead: 365,
		closed_dates: [],
		...overrides,
	};
}

export function utc(iso: string): Date {
	return new Date(iso);
}

export function isoStarts(slots: readonly { starts_at: Date }[]): string[] {
	return slots.map((slot) => slot.starts_at.toISOString());
}
