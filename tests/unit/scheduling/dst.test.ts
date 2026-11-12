import { describe, expect, it } from "vitest";
import { generateSlots } from "../../../src/domain/scheduling/index.js";
import { isoStarts, makeRules, utc } from "./fixtures.js";

const NOW = utc("2026-02-01T00:00:00Z");
const SUNDAY_ONLY = (start: string, end: string) => [{ day: 0, start, end }];

describe("daylight saving", () => {
	it("keeps 09:00 local on both sides of spring-forward (America/New_York, 2026-03-08)", () => {
		const rules = makeRules({ weekly: SUNDAY_ONLY("09:00", "10:00") });
		const slots = generateSlots(
			rules,
			{ from: utc("2026-03-01T00:00:00Z"), to: utc("2026-03-10T00:00:00Z") },
			[],
			NOW,
		);
		expect(isoStarts(slots)).toEqual([
			"2026-03-01T14:00:00.000Z", // EST, UTC-5
			"2026-03-08T13:00:00.000Z", // EDT, UTC-4
		]);
		expect(slots.map((s) => s.local_label)).toEqual([
			"Sunday, March 1st at 9:00 AM",
			"Sunday, March 8th at 9:00 AM",
		]);
	});

	it("skips wall times that do not exist on spring-forward day", () => {
		const rules = makeRules({ weekly: SUNDAY_ONLY("01:00", "05:00") });
		const slots = generateSlots(
			rules,
			{ from: utc("2026-03-08T00:00:00Z"), to: utc("2026-03-09T00:00:00Z") },
			[],
			NOW,
		);
		// 01:00 EST, (02:00 does not exist), 03:00 EDT, 04:00 EDT
		expect(isoStarts(slots)).toEqual([
			"2026-03-08T06:00:00.000Z",
			"2026-03-08T07:00:00.000Z",
			"2026-03-08T08:00:00.000Z",
		]);
	});

	it("keeps 09:00 local on both sides of fall-back (2026-11-01)", () => {
		const rules = makeRules({ weekly: SUNDAY_ONLY("09:00", "10:00") });
		const slots = generateSlots(
			rules,
			{ from: utc("2026-10-25T00:00:00Z"), to: utc("2026-11-03T00:00:00Z") },
			[],
			NOW,
		);
		expect(isoStarts(slots)).toEqual([
			"2026-10-25T13:00:00.000Z", // EDT
			"2026-11-01T14:00:00.000Z", // EST
		]);
	});

	it("resolves an ambiguous fall-back wall time to the earlier offset", () => {
		const rules = makeRules({
			weekly: SUNDAY_ONLY("01:00", "03:00"),
			slot_minutes: 30,
		});
		const slots = generateSlots(
			rules,
			{ from: utc("2026-11-01T00:00:00Z"), to: utc("2026-11-02T00:00:00Z") },
			[],
			NOW,
		);
		expect(isoStarts(slots)).toEqual([
			"2026-11-01T05:00:00.000Z", // 01:00 EDT
			"2026-11-01T05:30:00.000Z", // 01:30 EDT (earlier of the two 01:30s)
			"2026-11-01T07:00:00.000Z", // 02:00 EST
			"2026-11-01T07:30:00.000Z", // 02:30 EST
		]);
	});

	it("needs no adjustment in a zone without DST (Asia/Kolkata)", () => {
		const rules = makeRules({
			timezone: "Asia/Kolkata",
			weekly: [{ day: 2, start: "10:00", end: "12:00" }],
		});
		const slots = generateSlots(
			rules,
			{ from: utc("2026-03-01T00:00:00Z"), to: utc("2026-11-30T00:00:00Z") },
			[],
			NOW,
			3,
		);
		expect(isoStarts(slots).map((s) => s.slice(10))).toEqual([
			"T04:30:00.000Z",
			"T05:30:00.000Z",
			"T04:30:00.000Z",
		]);
	});
});
