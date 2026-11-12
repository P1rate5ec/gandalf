/** Timezone arithmetic on top of the runtime's Temporal. Pure: no clock reads. */

const HM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MS_PER_MINUTE = 60_000;

export function isValidTimezone(timezone: string): boolean {
	try {
		Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timezone);
		return timezone.length > 0;
	} catch {
		return false;
	}
}

/** "HH:MM" to minutes after midnight, or null when malformed. */
export function parseHm(value: string): number | null {
	const match = HM_PATTERN.exec(value);
	if (match?.[1] === undefined || match[2] === undefined) return null;
	return Number(match[1]) * 60 + Number(match[2]);
}

export function zonedAt(
	instant: Date,
	timezone: string,
): Temporal.ZonedDateTime {
	return Temporal.Instant.fromEpochMilliseconds(
		instant.getTime(),
	).toZonedDateTimeISO(timezone);
}

export function localDateOf(
	instant: Date,
	timezone: string,
): Temporal.PlainDate {
	return zonedAt(instant, timezone).toPlainDate();
}

/** 0 = Sunday .. 6 = Saturday. */
export function weekdayOf(date: Temporal.PlainDate): number {
	return date.dayOfWeek % 7;
}

export interface WallTime {
	instant: Date;
	/** False when the wall time falls in a spring-forward gap (the instant is then shifted). */
	exists: boolean;
}

/** Wall clock to instant. Ambiguous times resolve to the earlier offset. */
export function wallToInstant(
	timezone: string,
	date: Temporal.PlainDate,
	minuteOfDay: number,
): WallTime {
	const hour = Math.floor(minuteOfDay / 60);
	const minute = minuteOfDay % 60;
	const zoned = Temporal.ZonedDateTime.from(
		{
			timeZone: timezone,
			year: date.year,
			month: date.month,
			day: date.day,
			hour,
			minute,
		},
		{ disambiguation: "compatible" },
	);
	return {
		instant: new Date(zoned.epochMilliseconds),
		exists: zoned.hour === hour && zoned.minute === minute,
	};
}

export function addMinutes(instant: Date, minutes: number): Date {
	return new Date(instant.getTime() + minutes * MS_PER_MINUTE);
}

/** now + days, counted on the local calendar so DST does not shift the wall clock. */
export function addLocalDays(
	instant: Date,
	timezone: string,
	days: number,
): Date {
	return new Date(zonedAt(instant, timezone).add({ days }).epochMilliseconds);
}
