import { isValidTimezone, zonedAt } from "../scheduling/zone.js";

/*
 * The owner's reports (D-167): the weeks or months they are counted in, and the little arithmetic
 * on counts that reports need. Pure. Times are UTC inside; the business zone decides only where a
 * week or a month begins (invariant 11). A week begins on Monday.
 */

export const REPORT_PERIODS = ["week", "month"] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

export const isReportPeriod = (value: unknown): value is ReportPeriod =>
	value === "week" || value === "month";

export const DEFAULT_BUCKETS: Readonly<Record<ReportPeriod, number>> = {
	week: 8,
	month: 6,
};
export const MAX_BUCKETS = 26;

export interface Bucket {
	/** The first local day, YYYY-MM-DD. */
	readonly key: string;
	readonly starts_at: Date;
	readonly ends_at: Date;
	/** The one still under way: counted up to now. */
	readonly partial: boolean;
}

const startOf = (date: Temporal.PlainDate, timezone: string): Date =>
	new Date(date.toZonedDateTime({ timeZone: timezone }).epochMilliseconds);

/**
 * The last `count` weeks or months up to `now`, oldest first, the current one included (partial).
 * undefined for a zone that is not one (fail closed).
 */
export function periodBuckets(
	period: ReportPeriod,
	count: number,
	now: Date,
	timezone: string,
): Bucket[] | undefined {
	if (
		!isValidTimezone(timezone) ||
		!Number.isInteger(count) ||
		count < 1 ||
		count > MAX_BUCKETS
	)
		return undefined;
	const today = zonedAt(now, timezone).toPlainDate();
	const first =
		period === "week"
			? today.subtract({ days: today.dayOfWeek - 1 })
			: today.with({ day: 1 });
	const step = period === "week" ? { weeks: 1 } : { months: 1 };
	const out: Bucket[] = [];
	for (let i = count - 1; i >= 0; i--) {
		const from =
			period === "week"
				? first.subtract({ weeks: i })
				: first.subtract({ months: i });
		const to = from.add(step);
		out.push({
			key: from.toString(),
			starts_at: startOf(from, timezone),
			ends_at: startOf(to, timezone),
			partial: i === 0,
		});
	}
	return out;
}

/** The middle value, the lower of the two middle ones for an even count; null for none. */
export function median(values: readonly number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor((sorted.length - 1) / 2)] ?? null;
}

/** part of whole as a whole percent, rounded half up; null when whole is 0. */
export function percent(part: number, whole: number): number | null {
	if (whole <= 0) return null;
	return Math.floor((part * 200 + whole) / (whole * 2));
}

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
] as const;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** "Week of Mon 8 Dec" or "December 2026", for a bucket's first day; the same on every machine. */
export function bucketLabel(period: ReportPeriod, key: string): string {
	const date = Temporal.PlainDate.from(key);
	const month = MONTHS[date.month - 1] ?? "";
	if (period === "month") return `${month} ${date.year}`;
	return `Week of ${DAYS[date.dayOfWeek - 1]} ${date.day} ${month.slice(0, 3)}`;
}

/** Minutes in plain words: "12 min", "3 h 5 min", "2 days 4 h". */
export function minutesWords(minutes: number): string {
	const m = Math.max(0, Math.round(minutes));
	if (m < 60) return `${m} min`;
	const hours = Math.floor(m / 60);
	if (hours < 48)
		return m % 60 === 0 ? `${hours} h` : `${hours} h ${m % 60} min`;
	const days = Math.floor(hours / 24);
	return hours % 24 === 0 ? `${days} days` : `${days} days ${hours % 24} h`;
}
