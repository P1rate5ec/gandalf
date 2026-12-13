import type { ApiFailure, ApiResult } from "../oauth/port.js";
import type {
	BusyBlock,
	CalendarEntry,
	CalendarPort,
	NewEvent,
} from "./port.js";

/** An in-memory Google Calendar for tests and the practice drive. */
export class FakeCalendar implements CalendarPort {
	calendarList: CalendarEntry[] = [
		{ id: "primary-cal", name: "Work", primary: true, access: "owner" },
		{ id: "family-cal", name: "Family", primary: false, access: "owner" },
	];
	/** Busy blocks by calendar id. */
	readonly blocks = new Map<string, BusyBlock[]>();
	readonly events: (NewEvent & { calendar_id: string; event_id: string })[] =
		[];
	readonly calls: string[] = [];
	failNext: ApiFailure[] = [];

	private fail<T>(name: string): ApiResult<T> | undefined {
		this.calls.push(name);
		const code = this.failNext.shift();
		return code === undefined ? undefined : { ok: false, code };
	}

	async calendars() {
		return (
			this.fail<CalendarEntry[]>("calendars") ?? {
				ok: true as const,
				value: [...this.calendarList],
			}
		);
	}
	async busy(input: { calendar_ids: readonly string[]; from: Date; to: Date }) {
		const failed = this.fail<BusyBlock[]>("busy");
		if (failed !== undefined) return failed;
		const out = input.calendar_ids.flatMap((id) =>
			(this.blocks.get(id) ?? []).filter(
				(b) => b.ends_at > input.from && b.starts_at < input.to,
			),
		);
		return { ok: true as const, value: out };
	}
	async insertEvent(calendar_id: string, event: NewEvent) {
		const failed = this.fail<{ event_id: string }>("insertEvent");
		if (failed !== undefined) return failed;
		const event_id = `ev-${this.events.length + 1}`;
		this.events.push({ ...event, calendar_id, event_id });
		return { ok: true as const, value: { event_id } };
	}
}
