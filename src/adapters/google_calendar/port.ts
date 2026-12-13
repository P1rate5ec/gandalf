import type { AccessToken, ApiResult } from "../oauth/port.js";

/*
 * Google Calendar, as Gandalf may use it (D-157): list the owner's calendars so he can pick, read
 * only busy and free times of the picked ones (never event names), and add one approved visit to
 * one calendar he owns. Nothing is changed or deleted.
 */

export interface CalendarEntry {
	readonly id: string;
	readonly name: string;
	readonly primary: boolean;
	/** owner, writer, reader or freeBusyReader. */
	readonly access: string;
}

export interface BusyBlock {
	readonly starts_at: Date;
	readonly ends_at: Date;
}

export interface NewEvent {
	readonly summary: string;
	readonly description: string;
	readonly location: string | null;
	readonly starts_at: Date;
	readonly ends_at: Date;
}

export interface CalendarPort {
	calendars(): Promise<ApiResult<CalendarEntry[]>>;
	busy(input: {
		calendar_ids: readonly string[];
		from: Date;
		to: Date;
	}): Promise<ApiResult<BusyBlock[]>>;
	insertEvent(
		calendar_id: string,
		event: NewEvent,
	): Promise<ApiResult<{ event_id: string }>>;
}

export type CalendarFactory = (token: AccessToken) => CalendarPort;
