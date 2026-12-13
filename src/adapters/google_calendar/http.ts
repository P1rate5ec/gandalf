import {
	type FetchImpl,
	failureOf,
	field,
	request,
	text,
} from "../oauth/http.js";
import type { AccessToken, ApiResult } from "../oauth/port.js";
import type {
	BusyBlock,
	CalendarEntry,
	CalendarPort,
	NewEvent,
} from "./port.js";

/*
 * Google Calendar API v3 over HTTPS (sources in docs/research/2026-12-13-connections.md):
 * calendarList.list, freebusy.query (POST /freeBusy; calendars.<id>.busy[] with start inclusive and
 * end exclusive; a calendar with errors[] fails the whole read, so a wrong "free" is never assumed)
 * and events.insert on one calendar.
 */

const API = "https://www.googleapis.com/calendar/v3";
const MAX_CALENDARS = 50;

const when = (value: unknown): Date | undefined => {
	if (typeof value !== "string") return undefined;
	const at = new Date(value);
	return Number.isNaN(at.getTime()) ? undefined : at;
};

export class HttpCalendar implements CalendarPort {
	constructor(
		private readonly token: AccessToken,
		private readonly fetchImpl: FetchImpl = fetch,
		private readonly base = API,
	) {}

	private async call<T>(
		method: "GET" | "POST",
		path: string,
		read: (json: unknown) => T | undefined,
		body?: unknown,
	): Promise<ApiResult<T>> {
		const answer = await request(this.fetchImpl, `${this.base}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${await this.token()}`,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		if (!answer.ok) return answer;
		if (answer.status < 200 || answer.status >= 300)
			return { ok: false, code: failureOf(answer.status) };
		const value = read(answer.json);
		return value === undefined
			? { ok: false, code: "bad_answer" }
			: { ok: true, value };
	}

	calendars() {
		return this.call(
			"GET",
			"/users/me/calendarList?maxResults=250",
			(json): CalendarEntry[] | undefined => {
				const items = field(json, "items");
				if (!Array.isArray(items)) return undefined;
				return items.flatMap((c) => {
					const id = text(c, "id");
					if (id === null || id.length > 300) return [];
					return [
						{
							id,
							name: (text(c, "summaryOverride") ?? text(c, "summary") ?? id)
								.replace(/\p{Cc}+/gu, " ")
								.slice(0, 100),
							primary: field(c, "primary") === true,
							access: text(c, "accessRole") ?? "reader",
						},
					];
				});
			},
		);
	}

	busy(input: { calendar_ids: readonly string[]; from: Date; to: Date }) {
		const ids = input.calendar_ids.slice(0, MAX_CALENDARS);
		if (ids.length === 0)
			return Promise.resolve({ ok: true as const, value: [] as BusyBlock[] });
		return this.call(
			"POST",
			"/freeBusy",
			(json): BusyBlock[] | undefined => {
				const calendars = field(json, "calendars");
				const out: BusyBlock[] = [];
				for (const id of ids) {
					const one = field(calendars, id);
					const errors = field(one, "errors");
					if (one === undefined || (Array.isArray(errors) && errors.length > 0))
						return undefined;
					const busy = field(one, "busy");
					if (!Array.isArray(busy)) return undefined;
					for (const b of busy) {
						const starts_at = when(field(b, "start"));
						const ends_at = when(field(b, "end"));
						if (
							starts_at === undefined ||
							ends_at === undefined ||
							ends_at <= starts_at
						)
							return undefined;
						out.push({ starts_at, ends_at });
					}
				}
				return out;
			},
			{
				timeMin: input.from.toISOString(),
				timeMax: input.to.toISOString(),
				items: ids.map((id) => ({ id })),
			},
		);
	}

	insertEvent(calendar_id: string, event: NewEvent) {
		return this.call(
			"POST",
			`/calendars/${encodeURIComponent(calendar_id)}/events`,
			(json) => {
				const id = text(json, "id");
				return id === null ? undefined : { event_id: id };
			},
			{
				summary: event.summary,
				description: event.description,
				...(event.location === null ? {} : { location: event.location }),
				start: { dateTime: event.starts_at.toISOString() },
				end: { dateTime: event.ends_at.toISOString() },
			},
		);
	}
}
