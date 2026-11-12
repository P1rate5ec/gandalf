import { describe, expect, it } from "vitest";
import { generateSlots } from "../../../src/domain/scheduling/index.js";
import { isoStarts, makeRules, utc } from "./fixtures.js";

// 2026-11-17 is a Tuesday; New York is on EST (UTC-5) that week.
const TUE_RANGE = {
	from: utc("2026-11-17T05:00:00Z"),
	to: utc("2026-11-18T05:00:00Z"),
};
const LONG_AGO = utc("2026-11-01T00:00:00Z");

describe("generateSlots", () => {
	it("walks local days and steps by slot length", () => {
		const slots = generateSlots(makeRules(), TUE_RANGE, [], LONG_AGO);
		expect(isoStarts(slots)).toEqual([
			"2026-11-17T14:00:00.000Z",
			"2026-11-17T15:00:00.000Z",
			"2026-11-17T16:00:00.000Z",
		]);
		expect(slots[0]?.ends_at.toISOString()).toBe("2026-11-17T15:00:00.000Z");
		expect(slots[0]?.local_label).toBe("Tuesday, November 17th at 9:00 AM");
	});

	const gridCases: [string, Parameters<typeof makeRules>[0], string[]][] = [
		["buffer widens the step", { buffer_minutes: 30 }, ["14:00", "15:30"]],
		[
			"a slot must end inside the window",
			{ slot_minutes: 90 },
			["14:00", "15:30"],
		],
		[
			"30 minute slots",
			{ slot_minutes: 30 },
			["14:00", "14:30", "15:00", "15:30", "16:00", "16:30"],
		],
		[
			"two windows in one day, sorted",
			{
				weekly: [
					{ day: 2, start: "13:00", end: "14:00" },
					{ day: 2, start: "09:00", end: "10:00" },
				],
			},
			["14:00", "18:00"],
		],
		["no windows", { weekly: [] }, []],
		["closed date", { closed_dates: ["2026-11-17"] }, []],
		[
			"weekday with no window",
			{ weekly: [{ day: 3, start: "09:00", end: "12:00" }] },
			[],
		],
	];
	it.each(gridCases)("%s", (_name, overrides, hoursZ) => {
		const slots = generateSlots(makeRules(overrides), TUE_RANGE, [], LONG_AGO);
		expect(isoStarts(slots)).toEqual(
			hoursZ.map((t) => `2026-11-17T${t}:00.000Z`),
		);
	});

	describe("booked intervals", () => {
		const bookedAt = (from: string, to: string) => ({
			starts_at: utc(from),
			ends_at: utc(to),
		});

		it("half-open: a slot ending exactly when a booking starts is free", () => {
			const slots = generateSlots(
				makeRules(),
				TUE_RANGE,
				[bookedAt("2026-11-17T15:00:00Z", "2026-11-17T16:00:00Z")],
				LONG_AGO,
			);
			expect(isoStarts(slots)).toEqual([
				"2026-11-17T14:00:00.000Z",
				"2026-11-17T16:00:00.000Z",
			]);
		});

		it("expands bookings by the buffer on both sides", () => {
			const rules = makeRules({
				buffer_minutes: 15,
				weekly: [{ day: 2, start: "09:00", end: "17:00" }],
			});
			// grid: 09:00 10:15 11:30 12:45 14:00 15:15 (local). Off-grid booking 10:00-10:10.
			const slots = generateSlots(
				rules,
				TUE_RANGE,
				[bookedAt("2026-11-17T15:00:00Z", "2026-11-17T15:10:00Z")],
				LONG_AGO,
			);
			expect(isoStarts(slots)).toEqual([
				"2026-11-17T16:30:00.000Z",
				"2026-11-17T17:45:00.000Z",
				"2026-11-17T19:00:00.000Z",
				"2026-11-17T20:15:00.000Z",
			]);
		});

		it("buffer edge: touching the expanded boundary is not an overlap", () => {
			const rules = makeRules({
				buffer_minutes: 15,
				weekly: [{ day: 2, start: "09:00", end: "17:00" }],
			});
			// booking 11:30-12:30 local: slot 10:15-11:15 and slot 12:45 both touch exactly.
			const slots = generateSlots(
				rules,
				TUE_RANGE,
				[bookedAt("2026-11-17T16:30:00Z", "2026-11-17T17:30:00Z")],
				LONG_AGO,
			);
			expect(isoStarts(slots)).toEqual([
				"2026-11-17T14:00:00.000Z",
				"2026-11-17T15:15:00.000Z",
				"2026-11-17T17:45:00.000Z",
				"2026-11-17T19:00:00.000Z",
				"2026-11-17T20:15:00.000Z",
			]);
		});

		it("is independent of the order of booked intervals", () => {
			const a = bookedAt("2026-11-17T14:00:00Z", "2026-11-17T15:00:00Z");
			const b = bookedAt("2026-11-17T16:00:00Z", "2026-11-17T17:00:00Z");
			expect(
				isoStarts(generateSlots(makeRules(), TUE_RANGE, [a, b], LONG_AGO)),
			).toEqual(
				isoStarts(generateSlots(makeRules(), TUE_RANGE, [b, a], LONG_AGO)),
			);
		});
	});

	describe("lead time and horizon", () => {
		it("excludes slots starting before now + lead, keeps one starting exactly at it", () => {
			const slots = generateSlots(
				makeRules({ min_lead_minutes: 60 }),
				TUE_RANGE,
				[],
				utc("2026-11-17T14:00:00Z"),
			);
			expect(isoStarts(slots)).toEqual([
				"2026-11-17T15:00:00.000Z",
				"2026-11-17T16:00:00.000Z",
			]);
		});

		it("excludes slots beyond now + max_days_ahead", () => {
			const wide = {
				from: utc("2026-11-16T05:00:00Z"),
				to: utc("2026-11-25T05:00:00Z"),
			};
			const slots = generateSlots(
				makeRules({ max_days_ahead: 2 }),
				wide,
				[],
				utc("2026-11-17T12:00:00Z"),
			);
			// now = Tue 07:00 local; cutoff = Thu 07:00 local, so Thu 09:00 is out.
			expect(isoStarts(slots)).toEqual([
				"2026-11-17T14:00:00.000Z",
				"2026-11-17T15:00:00.000Z",
				"2026-11-17T16:00:00.000Z",
				"2026-11-18T14:00:00.000Z",
				"2026-11-18T15:00:00.000Z",
				"2026-11-18T16:00:00.000Z",
			]);
		});
	});

	describe("range, limit and determinism", () => {
		it("honours the range [from, to)", () => {
			const slots = generateSlots(
				makeRules(),
				{ from: utc("2026-11-17T15:00:00Z"), to: utc("2026-11-17T16:00:00Z") },
				[],
				LONG_AGO,
			);
			expect(isoStarts(slots)).toEqual(["2026-11-17T15:00:00.000Z"]);
		});

		it("returns ascending order across days and honours limit", () => {
			const wide = {
				from: utc("2026-11-16T05:00:00Z"),
				to: utc("2026-11-21T05:00:00Z"),
			};
			const all = generateSlots(makeRules(), wide, [], LONG_AGO);
			const times = all.map((s) => s.starts_at.getTime());
			expect(times).toEqual([...times].sort((x, y) => x - y));
			expect(all).toHaveLength(15);
			expect(generateSlots(makeRules(), wide, [], LONG_AGO, 4)).toEqual(
				all.slice(0, 4),
			);
			expect(generateSlots(makeRules(), wide, [], LONG_AGO, 0)).toEqual([]);
		});

		it("returns nothing when the range is empty or inverted", () => {
			const at = utc("2026-11-17T15:00:00Z");
			expect(
				generateSlots(makeRules(), { from: at, to: at }, [], LONG_AGO),
			).toEqual([]);
			expect(
				generateSlots(
					makeRules(),
					{ from: TUE_RANGE.to, to: TUE_RANGE.from },
					[],
					LONG_AGO,
				),
			).toEqual([]);
		});

		it("is deterministic", () => {
			expect(generateSlots(makeRules(), TUE_RANGE, [], LONG_AGO)).toEqual(
				generateSlots(makeRules(), TUE_RANGE, [], LONG_AGO),
			);
		});
	});
});
