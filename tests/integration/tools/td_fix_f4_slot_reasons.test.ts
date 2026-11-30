// td-fix F-4 (test day 2026-11-30, call 4da95d10): a request for a closed day (Saturday) or for a
// date past `max_days_ahead` got "I don't have any openings right now", the model searched again
// and again, and the caller never heard why. The slot tool must say why there is nothing on the
// asked day (the business does not book that day, or books only N days ahead) and give the next
// real openings in the same answer.
//
// Shape the implementer must meet (frozen):
// - `data.reason` is "closed_day" (the asked day has no booking hours) or "beyond_window" (the
//   asked day is past max_days_ahead); with "beyond_window", `data.max_days_ahead` is the number.
// - `data.slots` holds the next real openings: never empty while any opening exists, every one
//   bookable (a configured weekday, inside the window).
// - `speak` says the reason first (the weekday's name, or "<N> days"), then the openings; it never
//   says "I don't have any openings right now" when openings exist.
// Clock: START = Monday 2030-01-07 10:00 Toronto; weekdays 09:00-17:00; max_days_ahead 14.
import { afterEach, describe, expect, test } from "vitest";
import type { ToolResult } from "../../../src/tools/registry.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "./harness.js";

const TZ = "America/Toronto";
const SATURDAY = "2030-01-12";
const SUNDAY = "2030-01-13";
/** Monday 2030-01-28: 21 days after START, past max_days_ahead (14). */
const THREE_WEEKS = "2030-01-28";
/** The last moment a slot may start: START + 15 days (generous; the rule is 14 local days). */
const WINDOW_END = new Date("2030-01-22T05:00:00.000Z");
const NO_OPENINGS = /don't have any openings/i;

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

interface SlotView {
	starts_at: string;
	label: string;
}

function slotsOf(result: ToolResult): SlotView[] {
	const slots = (result.data as { slots?: unknown } | undefined)?.slots;
	return Array.isArray(slots) ? (slots as SlotView[]) : [];
}

function reasonOf(result: ToolResult): unknown {
	return (result.data as { reason?: unknown } | undefined)?.reason;
}

/** ISO weekday (1 = Monday ... 7 = Sunday) of an instant in the business timezone. */
function localWeekday(iso: string): number {
	return Temporal.Instant.from(iso).toZonedDateTimeISO(TZ).dayOfWeek;
}

function localDate(iso: string): string {
	return Temporal.Instant.from(iso)
		.toZonedDateTimeISO(TZ)
		.toPlainDate()
		.toString();
}

function expectBookable(slots: SlotView[]): void {
	expect(slots.length, "the next real openings are given").toBeGreaterThan(0);
	for (const slot of slots) {
		expect(localWeekday(slot.starts_at), slot.starts_at).toBeLessThanOrEqual(5);
		expect(new Date(slot.starts_at).getTime()).toBeLessThan(
			WINDOW_END.getTime(),
		);
	}
}

async function find(args: Record<string, unknown>): Promise<ToolResult> {
	h = await CallHarness.open({ config: SCHEDULING_CONFIG });
	return h.tool("find_appointment_slots", args);
}

describe("F-4: a closed day gets its reason and the next real openings", () => {
	test.each([
		["Saturday only", { from_date: SATURDAY, to_date: SATURDAY }],
		["from Saturday on", { from_date: SATURDAY }],
		["Sunday only", { from_date: SUNDAY, to_date: SUNDAY }],
	])("%s", async (_name, args) => {
		const result = await find(args);
		expect(result.status).toBe("ok");
		expect(reasonOf(result)).toBe("closed_day");
		const slots = slotsOf(result);
		expectBookable(slots);
		// The next openings after the asked day: Monday 2030-01-14, from 9:00 AM.
		expect(localDate(slots[0]?.starts_at ?? "")).toBe("2030-01-14");
		const speak = result.speak ?? "";
		expect(speak).not.toMatch(NO_OPENINGS);
		const day = args.from_date === SUNDAY ? "Sunday" : "Saturday";
		expect(speak).toContain(day);
		expect(speak).toContain("Monday, January 14th at 9:00 AM");
		// The reason comes first, then the openings.
		expect(speak.indexOf(day)).toBeLessThan(
			speak.indexOf("Monday, January 14th"),
		);
	});
});

describe("F-4: a date past max_days_ahead gets its reason and the next real openings", () => {
	test.each([
		["that day only", { from_date: THREE_WEEKS, to_date: THREE_WEEKS }],
		["from that day on", { from_date: THREE_WEEKS }],
	])("%s", async (_name, args) => {
		const result = await find(args);
		expect(result.status).toBe("ok");
		expect(reasonOf(result)).toBe("beyond_window");
		expect((result.data as { max_days_ahead?: unknown }).max_days_ahead).toBe(
			14,
		);
		expectBookable(slotsOf(result));
		const speak = result.speak ?? "";
		expect(speak).not.toMatch(NO_OPENINGS);
		expect(speak).toMatch(/\b14 days\b/);
		const first = slotsOf(result)[0]?.label ?? "<none>";
		expect(speak).toContain(first);
		expect(speak.search(/\b14 days\b/)).toBeLessThan(speak.indexOf(first));
	});
});

describe("F-4 controls: an open day in the window is unchanged", () => {
	test("Thursday: openings on Thursday, no reason, no refusal words", async () => {
		const result = await find({
			from_date: "2030-01-10",
			to_date: "2030-01-10",
		});
		expect(result.status).toBe("ok");
		expect(reasonOf(result)).toBeUndefined();
		const slots = slotsOf(result);
		expect(slots.length).toBeGreaterThan(0);
		for (const slot of slots)
			expect(localDate(slot.starts_at)).toBe("2030-01-10");
		expect(result.speak).toMatch(
			/^The next openings are Thursday, January 10th at 9:00 AM/,
		);
	});

	test("no dates: the next openings from now, no reason", async () => {
		const result = await find({});
		expect(result.status).toBe("ok");
		expect(reasonOf(result)).toBeUndefined();
		expect(result.speak).toMatch(/^The next openings are Monday, January 7th/);
	});
});
