// td-fix round 2, F-4 (independent review 2026-11-30, MINOR 3).
// - The 14-day window and the closed-day reason are judged in the business timezone, but nothing
//   pinned it: the round-1 tests run at 10:00 local, where local and UTC dates agree, so mutant
//   M12 (window computed in UTC) survived. Here the clock is 23:30 Toronto, already the next day
//   in UTC.
// - Last-day edge: the window ends at now + 14 local days at now's time of day. Asked for that
//   last day before its first slot time, the day is inside the window by date but none of its
//   slots can be booked: round 1 gives no reason and "I don't have any openings right now".
//
// Frozen expectations:
// - at 23:30 local on Monday 2030-01-07, Tuesday 2030-01-22 is past the window (reason
//   beyond_window, max_days_ahead 14) and Monday 2030-01-21 is not (no reason, its openings);
//   kills M12, which would take Jan 22 as inside the window and give no reason;
// - at 23:30 local on Friday / Sunday, the closed weekend day asked for is named by its local
//   weekday and the next openings are Monday's;
// - asked for the last day of the window when every slot on it is past the window's end, the
//   answer gives a reason (beyond_window, 14 days) and the next real openings, never "no
//   openings".
import { afterEach, describe, expect, test } from "vitest";
import type { ToolResult } from "../../../src/tools/registry.js";
import { createTestDeps, SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "./harness.js";

const TZ = "America/Toronto";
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

function dataOf(result: ToolResult): Record<string, unknown> {
	return (result.data ?? {}) as Record<string, unknown>;
}

function localDate(iso: string): string {
	return Temporal.Instant.from(iso)
		.toZonedDateTimeISO(TZ)
		.toPlainDate()
		.toString();
}

function localWeekday(iso: string): number {
	return Temporal.Instant.from(iso).toZonedDateTimeISO(TZ).dayOfWeek;
}

/** Runs the slot tool with the clock at `now` (an instant). */
async function findAt(
	now: string,
	args: Record<string, unknown>,
): Promise<ToolResult> {
	const deps = await createTestDeps(SCHEDULING_CONFIG);
	deps.clock.set(new Date(now));
	h = await CallHarness.open({ deps });
	return h.tool("find_appointment_slots", args);
}

/** The next real openings: some, each on a weekday, each no later than `windowEnd`. */
function expectBookable(slots: SlotView[], windowEnd: string): void {
	expect(slots.length, "the next real openings are given").toBeGreaterThan(0);
	for (const slot of slots) {
		expect(localWeekday(slot.starts_at), slot.starts_at).toBeLessThanOrEqual(5);
		expect(new Date(slot.starts_at).getTime()).toBeLessThanOrEqual(
			new Date(windowEnd).getTime(),
		);
	}
}

/** Monday 2030-01-07 23:30 in Toronto (UTC-5): already Tuesday 2030-01-08 in UTC. */
const MONDAY_2330 = "2030-01-08T04:30:00.000Z";
/** Its window ends Monday 2030-01-21 23:30 Toronto. */
const MONDAY_2330_WINDOW_END = "2030-01-22T04:30:00.000Z";

describe("F-4 r2: the window is judged in the business timezone near midnight", () => {
	test("23:30 local Monday: Tuesday the 22nd is past the 14-day window (kills M12)", async () => {
		const result = await findAt(MONDAY_2330, {
			from_date: "2030-01-22",
			to_date: "2030-01-22",
		});
		expect(result.status).toBe("ok");
		expect(dataOf(result).reason, JSON.stringify(result)).toBe("beyond_window");
		expect(dataOf(result).max_days_ahead).toBe(14);
		const slots = slotsOf(result);
		expectBookable(slots, MONDAY_2330_WINDOW_END);
		const speak = result.speak ?? "";
		expect(speak).not.toMatch(NO_OPENINGS);
		expect(speak).toMatch(/\b14 days\b/);
		const first = slots[0]?.label ?? "<none>";
		expect(speak).toContain(first);
		expect(speak.search(/\b14 days\b/)).toBeLessThan(speak.indexOf(first));
	});

	test("control, 23:30 local Monday: Monday the 21st is inside the window, no reason", async () => {
		const result = await findAt(MONDAY_2330, {
			from_date: "2030-01-21",
			to_date: "2030-01-21",
		});
		expect(result.status).toBe("ok");
		expect(dataOf(result).reason).toBeUndefined();
		const slots = slotsOf(result);
		expect(slots.length).toBeGreaterThan(0);
		for (const slot of slots)
			expect(localDate(slot.starts_at)).toBe("2030-01-21");
	});
});

describe("F-4 r2: a closed day is named by its local weekday near midnight", () => {
	test.each([
		// Friday 2030-01-11 23:30 Toronto = Saturday 04:30 UTC; asked for Saturday.
		[
			"Friday 23:30, asked Saturday",
			"2030-01-12T04:30:00.000Z",
			"2030-01-12",
			"Saturday",
		],
		// Sunday 2030-01-13 23:30 Toronto = Monday 04:30 UTC; asked for Sunday (today, locally).
		[
			"Sunday 23:30, asked Sunday",
			"2030-01-14T04:30:00.000Z",
			"2030-01-13",
			"Sunday",
		],
	])("%s", async (_name, now, day, weekday) => {
		const result = await findAt(now, { from_date: day, to_date: day });
		expect(result.status).toBe("ok");
		expect(dataOf(result).reason, JSON.stringify(result)).toBe("closed_day");
		const slots = slotsOf(result);
		expect(slots.length).toBeGreaterThan(0);
		expect(localDate(slots[0]?.starts_at ?? "")).toBe("2030-01-14");
		const speak = result.speak ?? "";
		expect(speak).not.toMatch(NO_OPENINGS);
		expect(speak).toContain(weekday);
		expect(speak).toContain("Monday, January 14th at 9:00 AM");
		expect(speak.indexOf(weekday)).toBeLessThan(
			speak.indexOf("Monday, January 14th"),
		);
	});

	test("control, Sunday 23:30: Monday the 14th is open, no reason", async () => {
		const result = await findAt("2030-01-14T04:30:00.000Z", {
			from_date: "2030-01-14",
			to_date: "2030-01-14",
		});
		expect(result.status).toBe("ok");
		expect(dataOf(result).reason).toBeUndefined();
		expect(localDate(slotsOf(result)[0]?.starts_at ?? "")).toBe("2030-01-14");
	});
});

/** Monday 2030-01-07 08:30 in Toronto: the window ends Monday 2030-01-21 08:30, before 9:00. */
const MONDAY_0830 = "2030-01-07T13:30:00.000Z";
const MONDAY_0830_WINDOW_END = "2030-01-21T13:30:00.000Z";

describe("F-4 r2: the last day of the window, every slot past the window's end", () => {
	test.each([
		["that day only", { from_date: "2030-01-21", to_date: "2030-01-21" }],
		["from that day on", { from_date: "2030-01-21" }],
	])("%s: a reason and the next real openings", async (_name, args) => {
		const result = await findAt(MONDAY_0830, args);
		expect(result.status).toBe("ok");
		expect(dataOf(result).reason, JSON.stringify(result)).toBe("beyond_window");
		expect(dataOf(result).max_days_ahead).toBe(14);
		const slots = slotsOf(result);
		expectBookable(slots, MONDAY_0830_WINDOW_END);
		const speak = result.speak ?? "";
		expect(speak).not.toMatch(NO_OPENINGS);
		expect(speak).toMatch(/\b14 days\b/);
		const first = slots[0]?.label ?? "<none>";
		expect(speak).toContain(first);
		expect(speak.search(/\b14 days\b/)).toBeLessThan(speak.indexOf(first));
	});

	test("control, 10:30 local: the last day still has its 9:00 and 10:00 openings, no reason", async () => {
		const result = await findAt("2030-01-07T15:30:00.000Z", {
			from_date: "2030-01-21",
			to_date: "2030-01-21",
		});
		expect(result.status).toBe("ok");
		expect(dataOf(result).reason).toBeUndefined();
		const slots = slotsOf(result);
		expect(slots.length).toBeGreaterThan(0);
		for (const slot of slots)
			expect(localDate(slot.starts_at)).toBe("2030-01-21");
	});
});
