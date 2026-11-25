import {
	addDays,
	dateKey,
	localDate,
	startOfLocalDay,
} from "../../domain/automations/run/local_days.js";
import type { ServiceDeps } from "../deps.js";

/*
 * Days in the business's own calendar (invariant 11). Without a configured timezone there is
 * no such day: undefined, and the caller refuses.
 */

/** "2030-01-31", already checked by a schema. */
export type Day = string;

const parts = (day: Day) => {
	const [y = 0, m = 0, d = 0] = day.split("-").map(Number);
	return { y, m, d };
};

const instant = (ms: number | undefined): Date | undefined =>
	ms === undefined ? undefined : new Date(ms);

/** The first instant after the day. */
export function endOfDay(deps: ServiceDeps, day: Day): Date | undefined {
	const zone = deps.config.locale.timezone;
	return zone === undefined
		? undefined
		: instant(startOfLocalDay(addDays(parts(day), 1), zone));
}

/** The day whose end the instant is (`endOfDay` turned around). */
export function dayEndedAt(deps: ServiceDeps, end: Date): Day | undefined {
	const zone = deps.config.locale.timezone;
	const date =
		zone === undefined ? undefined : localDate(end.getTime() - 1, zone);
	return date === undefined ? undefined : dateKey(date);
}

/** Words for the day whose end the instant is, such as January 31, 2030. */
export function dayWords(deps: ServiceDeps, end: Date): string | null {
	const day = dayEndedAt(deps, end);
	return day === undefined ? null : wordsOf(day);
}

export function wordsOf(day: Day): string {
	const { y, m, d } = parts(day);
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "UTC",
		year: "numeric",
		month: "long",
		day: "numeric",
	}).format(new Date(Date.UTC(y, m - 1, d)));
}

/** The instants [start, end) of the local month an instant is in. */
export function monthOf(
	deps: ServiceDeps,
	at: Date,
): { start: Date; end: Date } | undefined {
	const zone = deps.config.locale.timezone;
	const date = zone === undefined ? undefined : localDate(at.getTime(), zone);
	if (zone === undefined || date === undefined) return undefined;
	const next =
		date.m === 12
			? { y: date.y + 1, m: 1, d: 1 }
			: { y: date.y, m: date.m + 1, d: 1 };
	const start = instant(startOfLocalDay({ ...date, d: 1 }, zone));
	const end = instant(startOfLocalDay(next, zone));
	return start === undefined || end === undefined ? undefined : { start, end };
}

/** The instant of a wall-clock time of the business day; undefined when there is no such time. */
export function instantAt(
	deps: ServiceDeps,
	day: Day,
	clock: string,
): Date | undefined {
	const zone = deps.config.locale.timezone;
	const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
	const start =
		zone === undefined ? undefined : startOfLocalDay(parts(day), zone);
	if (zone === undefined || time === null || start === undefined)
		return undefined;
	const minutes = Number(time[1]) * 60 + Number(time[2]);
	/* A change of clocks moves the rest of that day by up to an hour. */
	for (const off of [0, -60, 60]) {
		const at = new Date(start + (minutes + off) * 60_000);
		const shown = new Intl.DateTimeFormat("en-GB", {
			timeZone: zone,
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		}).format(at);
		const date = localDate(at.getTime(), zone);
		if (shown === clock && date !== undefined && dateKey(date) === day)
			return at;
	}
	return undefined;
}
