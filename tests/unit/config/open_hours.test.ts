/**
 * Whether the business is open is computed by code from the configured hours in the business
 * timezone, never by the model. Anything not configured is unknown. Toronto changes its clocks
 * on 2030-03-10 (02:00 becomes 03:00) and 2030-11-03 (02:00 becomes 01:00).
 */
import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { businessOpenState } from "../../../src/config/open_hours.js";
import { buildTurnContext } from "../../../src/receptionist/prompt.js";

const HOURS = {
	weekly: [
		{ day: 0, open: "01:15", close: "03:30" },
		{ day: 1, open: "08:00", close: "12:00" },
		{ day: 1, open: "13:00", close: "17:00" },
		{ day: 5, open: "08:00", close: "17:00" },
	],
	closed_dates: ["2030-01-14"],
};
const config = (over: Record<string, unknown> = {}) =>
	parseBusinessConfig({
		locale: { timezone: "America/Toronto" },
		hours: HOURS,
		...over,
	});
const at = (iso: string, c = config()) => businessOpenState(c, new Date(iso));

describe("businessOpenState", () => {
	test.each([
		// Monday 2030-01-07, Toronto is UTC-5.
		["2030-01-07T12:59:59Z", "closed"],
		["2030-01-07T13:00:00Z", "open"],
		["2030-01-07T16:59:59Z", "open"],
		["2030-01-07T17:00:00Z", "closed"], // the lunch gap: close is exclusive
		["2030-01-07T18:00:00Z", "open"],
		["2030-01-07T22:00:00Z", "closed"],
		// Tuesday has no window; Monday evening is still Monday locally (UTC Tuesday).
		["2030-01-08T15:00:00Z", "closed"],
		["2030-01-08T02:00:00Z", "closed"],
		// A closed date beats its weekday's windows, and only its local day.
		["2030-01-14T15:00:00Z", "closed"],
		["2030-01-21T15:00:00Z", "open"],
	])("%s is %s", (iso, state) => {
		expect(at(iso)).toBe(state);
	});

	test.each([
		// The same wall time is another instant in summer (UTC-4).
		["2030-07-01T12:00:00Z", "open"],
		["2030-07-01T11:59:59Z", "closed"],
		["2030-07-01T21:00:00Z", "closed"],
		// Spring forward, Sunday 2030-03-10: 01:15 to 03:30 local, 02:00 to 03:00 never happens.
		["2030-03-10T06:14:59Z", "closed"], // 01:14:59 EST
		["2030-03-10T06:15:00Z", "open"], // 01:15 EST
		["2030-03-10T06:59:59Z", "open"], // 01:59:59 EST
		["2030-03-10T07:00:00Z", "open"], // 03:00 EDT
		["2030-03-10T07:30:00Z", "closed"], // 03:30 EDT
		// The Monday after the change is on the new offset.
		["2030-03-11T11:59:59Z", "closed"],
		["2030-03-11T12:00:00Z", "open"],
		// Fall back, Sunday 2030-11-03: 01:00 to 02:00 local happens twice.
		["2030-11-03T05:14:59Z", "closed"], // 01:14:59 EDT
		["2030-11-03T05:30:00Z", "open"], // 01:30 EDT
		["2030-11-03T06:00:00Z", "closed"], // 01:00 EST again: the wall clock says not yet
		["2030-11-03T06:30:00Z", "open"], // 01:30 EST
		["2030-11-03T08:30:00Z", "closed"], // 03:30 EST
		["2030-11-04T12:59:59Z", "closed"],
		["2030-11-04T13:00:00Z", "open"],
	])("across a clock change: %s is %s", (iso, state) => {
		expect(at(iso)).toBe(state);
	});

	test("anything not configured is unknown", () => {
		const iso = "2030-01-07T15:00:00Z";
		expect(at(iso, parseBusinessConfig({}))).toBe("unknown");
		expect(at(iso, parseBusinessConfig({ hours: HOURS }))).toBe("unknown");
		expect(at(iso, config({ hours: undefined }))).toBe("unknown");
		expect(at(iso, config({ hours: { weekly: [] } }))).toBe("unknown");
		// Only a closed date is known: that day is closed, every other day unknown.
		const dates = config({ hours: { closed_dates: ["2030-01-07"] } });
		expect(at(iso, dates)).toBe("closed");
		expect(at("2030-01-08T15:00:00Z", dates)).toBe("unknown");
		// Booking windows are not business hours.
		expect(
			at(
				iso,
				parseBusinessConfig({
					locale: { timezone: "America/Toronto" },
					scheduling: {
						weekly: [{ day: 1, open: "08:00", close: "17:00" }],
					},
				}),
			),
		).toBe("unknown");
	});
});

describe("the turn context", () => {
	test("says open, closed (no transfer, book or take a callback) or unknown", () => {
		const open = buildTurnContext(config(), new Date("2030-01-07T15:00:00Z"));
		expect(open).toContain("the business is open right now");
		const closed = buildTurnContext(config(), new Date("2030-01-07T23:00:00Z"));
		expect(closed).toContain("the business is closed right now");
		expect(closed).toContain("do not offer a transfer");
		expect(closed).toContain("callback");
		for (const c of [config({ hours: undefined }), parseBusinessConfig({})]) {
			const unknown = buildTurnContext(c, new Date("2030-01-07T15:00:00Z"));
			expect(unknown).toContain("not known whether the business is open");
			expect(unknown).not.toContain("is closed right now");
		}
		for (const text of [open, closed]) {
			expect(text.startsWith("[")).toBe(true);
			expect(text.endsWith("]")).toBe(true);
			// The hours themselves are a fact for get_business_info, never in the context.
			expect(text).not.toMatch(/17:00|13:00|08:00/);
		}
	});

	test("names the configured appointment types, and none when there are none", () => {
		const now = new Date("2030-01-07T15:00:00Z");
		const typed = config({
			scheduling: {
				types: {
					owner_call: { minutes: 15, mode: "act" },
					delivery_slot: { minutes: 60, mode: "draft" },
				},
			},
		});
		const text = buildTurnContext(typed, now);
		expect(text).toContain("owner_call (a call with the owner, you book it)");
		expect(text).toContain(
			"delivery_slot (a delivery slot, a request the team confirms)",
		);
		expect(buildTurnContext(config(), now)).not.toContain("appointment types");
	});
});
