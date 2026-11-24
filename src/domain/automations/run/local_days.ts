import { zoneFormat } from "../engine/quiet_hours.js";
import { utcMs } from "../engine/read.js";

/*
 * Calendar days in a named time zone (invariant 11: UTC inside, the zone applied only
 * here). Pure. An unknown zone gives undefined, never a guess.
 */

export interface LocalDate {
	readonly y: number;
	readonly m: number;
	readonly d: number;
}

const DAY_MS = 86_400_000;

function wallClock(ms: number, zone: Intl.DateTimeFormat): number {
	const get: Record<string, number> = {};
	for (const part of zone.formatToParts(new Date(ms)))
		if (part.type !== "literal") get[part.type] = Number(part.value);
	return utcMs(
		get.year ?? 0,
		get.month ?? 0,
		get.day ?? 0,
		get.hour ?? 0,
		get.minute ?? 0,
		get.second ?? 0,
	);
}

/** The calendar date at an instant in the zone. */
export function localDate(ms: number, timezone: string): LocalDate | undefined {
	const zone = zoneFormat(timezone);
	if (zone === undefined) return undefined;
	const local = new Date(wallClock(ms, zone));
	return {
		y: local.getUTCFullYear(),
		m: local.getUTCMonth() + 1,
		d: local.getUTCDate(),
	};
}

/** `date` moved by whole calendar days. */
export function addDays(date: LocalDate, days: number): LocalDate {
	const moved = new Date(utcMs(date.y, date.m, date.d, 0, 0) + days * DAY_MS);
	return {
		y: moved.getUTCFullYear(),
		m: moved.getUTCMonth() + 1,
		d: moved.getUTCDate(),
	};
}

/** The first instant of the date in the zone (the gap at a change of clocks included). */
export function startOfLocalDay(
	date: LocalDate,
	timezone: string,
): number | undefined {
	const zone = zoneFormat(timezone);
	if (zone === undefined) return undefined;
	const wanted = utcMs(date.y, date.m, date.d, 0, 0);
	let guess = wanted;
	/* Two corrections settle every offset; a skipped midnight settles just after it. */
	for (let i = 0; i < 3; i++) {
		const off = wallClock(guess, zone) - wanted;
		if (off === 0) return guess;
		guess -= off;
	}
	return guess;
}

/** The instants [start, end) of the local day `days` after the local day of `ms`. */
export function localDayAfter(
	ms: number,
	days: number,
	timezone: string,
): { start: number; end: number } | undefined {
	const from = localDate(ms, timezone);
	if (from === undefined) return undefined;
	const date = addDays(from, days);
	const start = startOfLocalDay(date, timezone);
	const end = startOfLocalDay(addDays(date, 1), timezone);
	return start === undefined || end === undefined ? undefined : { start, end };
}

export function dateKey(date: LocalDate): string {
	const two = (n: number) => String(n).padStart(2, "0");
	return `${date.y}-${two(date.m)}-${two(date.d)}`;
}

/** A message's plain words for an instant in the zone, or undefined for an unknown zone. */
export function wordsForInstant(
	ms: number,
	timezone: string,
): string | undefined {
	if (zoneFormat(timezone) === undefined) return undefined;
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		weekday: "long",
		month: "long",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
		timeZoneName: "short",
	})
		.format(new Date(ms))
		.replaceAll(" ", " ");
}
