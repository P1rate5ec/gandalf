import {
	field,
	iso,
	isRecord,
	parseInstant,
	positiveInteger,
	utcMs,
} from "./read.js";

/*
 * Quiet hours in the recipient's time zone (spec E-19; invariant 11: UTC inside, the
 * zone applied only here). `quiet` is { start: "HH:MM", end: "HH:MM" } local wall-clock
 * time: quiet from start (inclusive) to end (exclusive); start later than end wraps
 * midnight; start equal to end is quiet all day. Zone arithmetic uses the platform's
 * Intl, with daylight-saving gaps and overlaps resolved by checking every candidate
 * instant against the zone's own clock. Invalid instant, zone or quiet hours: null.
 */

export interface QuietWindow {
	/** Minutes after local midnight. */
	readonly start: number;
	readonly end: number;
}

interface LocalTime {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
}

const DAY_MS = 86_400_000;
/** Letters first, then the characters of IANA names; offsets ("+05:00") are refused. */
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_CACHED_ZONES = 1000;
const FORMATS = new Map<string, Intl.DateTimeFormat>();

/** The zone's formatter, or undefined for a zone the runtime does not know. */
export function zoneFormat(timezone: unknown): Intl.DateTimeFormat | undefined {
	if (typeof timezone !== "string" || !ZONE_NAME.test(timezone))
		return undefined;
	const cached = FORMATS.get(timezone);
	if (cached !== undefined) return cached;
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone: timezone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
	} catch {
		return undefined;
	}
	if (FORMATS.size < MAX_CACHED_ZONES) FORMATS.set(timezone, format);
	return format;
}

export function isValidTimeZone(timezone: unknown): boolean {
	return zoneFormat(timezone) !== undefined;
}

/** The quiet window, or undefined when `quiet` is not exactly two valid clock times. */
export function quietWindow(quiet: unknown): QuietWindow | undefined {
	if (!isRecord(quiet)) return undefined;
	try {
		const start = clockMinutes(field(quiet, "start"));
		const end = clockMinutes(field(quiet, "end"));
		return start === undefined || end === undefined
			? undefined
			: Object.freeze({ start, end });
	} catch {
		return undefined;
	}
}

function clockMinutes(value: unknown): number | undefined {
	if (typeof value !== "string") return undefined;
	const match = CLOCK.exec(value);
	return match === null ? undefined : Number(match[1]) * 60 + Number(match[2]);
}

function localTime(ms: number, format: Intl.DateTimeFormat): LocalTime {
	const parts: Record<string, number> = Object.create(null);
	for (const part of format.formatToParts(ms))
		if (part.type !== "literal") parts[part.type] = Number(part.value);
	return {
		year: parts.year ?? Number.NaN,
		month: parts.month ?? Number.NaN,
		day: parts.day ?? Number.NaN,
		hour: (parts.hour ?? Number.NaN) % 24,
		minute: parts.minute ?? Number.NaN,
		second: parts.second ?? Number.NaN,
	};
}

/** Local wall-clock time as if it were UTC, at whole-second precision. */
function wallMs(ms: number, format: Intl.DateTimeFormat): number {
	const t = localTime(ms, format);
	return utcMs(t.year, t.month, t.day, t.hour, t.minute, t.second);
}

function offsetMs(ms: number, format: Intl.DateTimeFormat): number {
	return wallMs(ms, format) - (ms - (((ms % 1000) + 1000) % 1000));
}

function isQuietMinute(minute: number, quiet: QuietWindow): boolean {
	if (quiet.start === quiet.end) return true;
	return quiet.start < quiet.end
		? minute >= quiet.start && minute < quiet.end
		: minute >= quiet.start || minute < quiet.end;
}

export function isQuietMs(
	ms: number,
	format: Intl.DateTimeFormat,
	quiet: QuietWindow,
): boolean {
	const t = localTime(ms, format);
	return isQuietMinute(t.hour * 60 + t.minute, quiet);
}

/**
 * The instants at which the zone's clock reads `wall` (two in a fall-back overlap, one
 * normally); in a spring-forward gap, the first instant after the gap.
 */
function instantsAtWall(wall: number, format: Intl.DateTimeFormat): number[] {
	const before = wall - offsetMs(wall - DAY_MS, format);
	const after = wall - offsetMs(wall + DAY_MS, format);
	const exact = [...new Set([before, after])]
		.filter((t) => wallMs(t, format) === wall)
		.sort((a, b) => a - b);
	if (exact.length > 0) return exact;
	/* A gap: the local clock jumps over `wall`. Find the first second it reads later. */
	let lo = Math.min(before, after);
	let hi = Math.max(before, after);
	if (wallMs(hi, format) < wall) return [];
	while (hi - lo > 1000) {
		const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
		if (wallMs(mid, format) >= wall) hi = mid;
		else lo = mid;
	}
	return [hi];
}

/** The first instant at or after `from` outside quiet hours; null when there is none. */
export function nextAllowedMs(
	from: number,
	format: Intl.DateTimeFormat,
	quiet: QuietWindow,
): number | null {
	if (!isQuietMs(from, format, quiet)) return from;
	if (quiet.start === quiet.end) return null;
	const today = localTime(from, format);
	const endHour = Math.floor(quiet.end / 60);
	const endMinute = quiet.end % 60;
	for (let days = 0; days <= 2; days++) {
		const wall = utcMs(
			today.year,
			today.month,
			today.day + days,
			endHour,
			endMinute,
		);
		for (const t of instantsAtWall(wall, format))
			if (t > from && !isQuietMs(t, format, quiet)) return t;
	}
	return null;
}

export function isQuietAt(
	at: unknown,
	timezone: unknown,
	quiet: unknown,
): boolean | null {
	const ms = parseInstant(at);
	const format = zoneFormat(timezone);
	const window = quietWindow(quiet);
	if (ms === undefined || format === undefined || window === undefined)
		return null;
	try {
		return isQuietMs(ms, format, window);
	} catch {
		return null;
	}
}

export function nextAllowedInstant(
	from: unknown,
	timezone: unknown,
	quiet: unknown,
): string | null {
	const ms = parseInstant(from);
	const format = zoneFormat(timezone);
	const window = quietWindow(quiet);
	if (ms === undefined || format === undefined || window === undefined)
		return null;
	try {
		const next = nextAllowedMs(ms, format, window);
		return next === null ? null : iso(next);
	} catch {
		return null;
	}
}

/** The longest direct-reply window; a longer one is not set (ruling S6). */
export const MAX_DIRECT_REPLY_MINUTES = 60;

/** Within window minutes after the contact's own message, inclusive; never before it. */
export function directReplyMs(
	messageAt: number,
	now: number,
	windowMinutes: unknown,
): boolean {
	const minutes = positiveInteger(windowMinutes);
	if (minutes === undefined || minutes > MAX_DIRECT_REPLY_MINUTES) return false;
	const elapsed = now - messageAt;
	return elapsed >= 0 && elapsed <= minutes * 60_000;
}

export function isDirectReply(input: unknown): boolean {
	if (!isRecord(input)) return false;
	try {
		const messageAt = parseInstant(field(input, "message_at"));
		const now = parseInstant(field(input, "now"));
		if (messageAt === undefined || now === undefined) return false;
		return directReplyMs(messageAt, now, field(input, "window_minutes"));
	} catch {
		return false;
	}
}
