export interface WeeklyWindow {
	/** 0 = Sunday .. 6 = Saturday. */
	day: number;
	/** "HH:MM" wall time in the business timezone. */
	start: string;
	end: string;
}

export interface AvailabilityRules {
	/** IANA timezone of the business. */
	timezone: string;
	weekly: WeeklyWindow[];
	slot_minutes: number;
	buffer_minutes: number;
	min_lead_minutes: number;
	max_days_ahead: number;
	/** "YYYY-MM-DD" in the business timezone. */
	closed_dates: string[];
}

/** Half-open interval of UTC instants: [starts_at, ends_at). */
export interface Interval {
	starts_at: Date;
	ends_at: Date;
}

export interface Slot extends Interval {
	local_label: string;
}

export interface TimeRange {
	from: Date;
	to: Date;
}

export interface RulesError {
	code:
		| "invalid_timezone"
		| "invalid_window"
		| "overlapping_windows"
		| "invalid_slot_minutes"
		| "invalid_setting"
		| "invalid_date";
	message: string;
}

export interface BookableError {
	code:
		| "outside_hours"
		| "too_soon"
		| "too_far"
		| "closed_date"
		| "overlaps"
		| "misaligned";
	message: string;
}
