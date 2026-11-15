import { describe, expect, it } from "vitest";
import { isBookableSlot } from "../../../src/domain/scheduling/index.js";
import { expectErr } from "../../support/narrow.js";
import { makeRules, utc } from "./fixtures.js";

const NOW = utc("2026-11-10T12:00:00Z");
const slot = (start: string, end: string) => ({
	starts_at: utc(start),
	ends_at: utc(end),
});

describe("isBookableSlot", () => {
	it("accepts a free, aligned slot", () => {
		const interval = slot("2026-11-17T15:00:00Z", "2026-11-17T16:00:00Z");
		expect(isBookableSlot(makeRules(), interval, [], NOW)).toEqual({
			ok: true,
			value: interval,
		});
	});

	type Case = [
		string,
		Parameters<typeof makeRules>[0],
		[string, string],
		[string, string][],
		string,
		string?,
	];
	const cases: Case[] = [
		[
			"before opening",
			{},
			["2026-11-17T13:00:00Z", "2026-11-17T14:00:00Z"],
			[],
			"outside_hours",
		],
		[
			"after closing",
			{},
			["2026-11-17T17:00:00Z", "2026-11-17T18:00:00Z"],
			[],
			"outside_hours",
		],
		[
			"straddles closing",
			{},
			["2026-11-17T16:30:00Z", "2026-11-17T17:30:00Z"],
			[],
			"outside_hours",
		],
		[
			"weekend",
			{},
			["2026-11-21T15:00:00Z", "2026-11-21T16:00:00Z"],
			[],
			"outside_hours",
		],
		[
			"off the grid",
			{},
			["2026-11-17T15:30:00Z", "2026-11-17T16:30:00Z"],
			[],
			"misaligned",
		],
		[
			"wrong length",
			{},
			["2026-11-17T15:00:00Z", "2026-11-17T15:30:00Z"],
			[],
			"misaligned",
		],
		[
			"inverted interval",
			{},
			["2026-11-17T16:00:00Z", "2026-11-17T15:00:00Z"],
			[],
			"misaligned",
		],
		[
			"closed date",
			{ closed_dates: ["2026-11-17"] },
			["2026-11-17T15:00:00Z", "2026-11-17T16:00:00Z"],
			[],
			"closed_date",
		],
		[
			"too soon",
			{ min_lead_minutes: 60 },
			["2026-11-10T15:00:00Z", "2026-11-10T16:00:00Z"],
			[],
			"too_soon",
			"2026-11-10T14:30:00Z",
		],
		[
			"in the past",
			{},
			["2026-11-03T15:00:00Z", "2026-11-03T16:00:00Z"],
			[],
			"too_soon",
		],
		[
			"too far",
			{ max_days_ahead: 3 },
			["2026-11-17T15:00:00Z", "2026-11-17T16:00:00Z"],
			[],
			"too_far",
		],
		[
			"overlaps a booking",
			{},
			["2026-11-17T15:00:00Z", "2026-11-17T16:00:00Z"],
			[["2026-11-17T15:30:00Z", "2026-11-17T16:30:00Z"]],
			"overlaps",
		],
		[
			"inside buffer of a booking",
			{
				buffer_minutes: 15,
				weekly: [{ day: 2, start: "09:00", end: "17:00" }],
			},
			["2026-11-17T15:15:00Z", "2026-11-17T16:15:00Z"],
			[["2026-11-17T14:00:00Z", "2026-11-17T15:10:00Z"]],
			"overlaps",
		],
	];
	it.each(cases)(
		"rejects %s",
		(_name, overrides, [from, to], booked, code, now) => {
			const result = isBookableSlot(
				makeRules(overrides),
				slot(from, to),
				booked.map(([a, b]) => slot(a, b)),
				now === undefined ? NOW : utc(now),
			);
			const { error } = expectErr(result);
			expect(error.code).toBe(code);
			expect(error.message.length).toBeGreaterThan(0);
		},
	);

	it("accepts a slot that exactly touches a booking (half-open)", () => {
		const result = isBookableSlot(
			makeRules(),
			slot("2026-11-17T15:00:00Z", "2026-11-17T16:00:00Z"),
			[slot("2026-11-17T16:00:00Z", "2026-11-17T17:00:00Z")],
			NOW,
		);
		expect(result.ok).toBe(true);
	});

	it("is consistent with the DST-skipped wall time", () => {
		const rules = makeRules({
			weekly: [{ day: 0, start: "01:00", end: "05:00" }],
		});
		const result = isBookableSlot(
			rules,
			slot("2026-03-08T07:00:00Z", "2026-03-08T08:00:00Z"), // 03:00 EDT: valid
			[],
			utc("2026-02-01T00:00:00Z"),
		);
		expect(result.ok).toBe(true);
	});
});
