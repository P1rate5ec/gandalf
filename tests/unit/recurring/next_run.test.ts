// When a routine runs: UTC from the business's wall clock, through both clock changes, and the
// gate every schedule passes.
import { describe, expect, test } from "vitest";
import {
	fallsOn,
	MAX_COUNTED,
	nextRunAfter,
	runsBetween,
} from "../../../src/domain/recurring/next_run.js";
import {
	timeWords,
	whenWords,
	zoneWords,
} from "../../../src/domain/recurring/read_back.js";
import {
	checkSchedule,
	type RoutineSchedule,
	sameSchedule,
} from "../../../src/domain/recurring/schedule.js";

const TZ = "America/Toronto";
const at = (iso: string) => new Date(iso);
const next = (s: RoutineSchedule, after: string, tz = TZ) =>
	nextRunAfter(s, tz, at(after))?.toISOString();

describe("next run", () => {
	test("every Monday at 8 AM Toronto: 13:00 UTC in winter, 12:00 UTC in summer", () => {
		const monday: RoutineSchedule = {
			kind: "weekly",
			days: [1],
			time: "08:00",
		};
		expect(next(monday, "2026-12-13T12:00:00Z")).toBe(
			"2026-12-14T13:00:00.000Z",
		);
		expect(next(monday, "2026-07-01T12:00:00Z")).toBe(
			"2026-07-06T12:00:00.000Z",
		);
	});

	test("strictly after: a run at its own instant is followed by the next one", () => {
		const daily: RoutineSchedule = { kind: "daily", time: "08:00" };
		expect(next(daily, "2026-12-14T13:00:00Z")).toBe(
			"2026-12-15T13:00:00.000Z",
		);
		expect(next(daily, "2026-12-14T12:59:59.999Z")).toBe(
			"2026-12-14T13:00:00.000Z",
		);
	});

	test("spring forward: 2:30 AM does not exist on 2026-03-08 and runs at 3:30 AM", () => {
		const daily: RoutineSchedule = { kind: "daily", time: "02:30" };
		// 2:30 EST the day before is 07:30 UTC; 3:30 EDT on the day is 07:30 UTC too.
		expect(next(daily, "2026-03-07T08:00:00Z")).toBe(
			"2026-03-08T07:30:00.000Z",
		);
		expect(next(daily, "2026-03-08T07:30:00Z")).toBe(
			"2026-03-09T06:30:00.000Z",
		);
	});

	test("fall back: 1:30 AM happens twice on 2026-11-01 and runs once, the first time", () => {
		const daily: RoutineSchedule = { kind: "daily", time: "01:30" };
		const first = next(daily, "2026-10-31T12:00:00Z");
		expect(first).toBe("2026-11-01T05:30:00.000Z");
		// After the first 1:30 (EDT) the next run is the next day, not the second 1:30 (EST).
		expect(next(daily, first as string)).toBe("2026-11-02T06:30:00.000Z");
	});

	test("8 AM stays 8 AM on the wall across the change", () => {
		const daily: RoutineSchedule = { kind: "daily", time: "08:00" };
		expect(next(daily, "2026-03-07T14:00:00Z")).toBe(
			"2026-03-08T12:00:00.000Z",
		);
		expect(next(daily, "2026-10-31T13:00:00Z")).toBe(
			"2026-11-01T13:00:00.000Z",
		);
	});

	test("a zone ahead of UTC: the business day, not the UTC day", () => {
		const monday: RoutineSchedule = {
			kind: "weekly",
			days: [1],
			time: "07:00",
		};
		// Sunday 22:00 UTC is Monday 09:00 in Sydney (AEDT, +11): Monday's 7:00 has passed.
		expect(next(monday, "2026-12-13T22:00:00Z", "Australia/Sydney")).toBe(
			"2026-12-20T20:00:00.000Z",
		);
	});

	test("weekdays skip the weekend", () => {
		const weekdays: RoutineSchedule = {
			kind: "weekly",
			days: [1, 2, 3, 4, 5],
			time: "16:00",
		};
		// Friday 2026-12-18 after 4 PM: next is Monday.
		expect(next(weekdays, "2026-12-18T22:00:00Z")).toBe(
			"2026-12-21T21:00:00.000Z",
		);
	});

	test("monthly day, last day and nth weekday", () => {
		expect(
			next(
				{ kind: "monthly_day", day: 15, time: "10:00" },
				"2026-12-15T16:00:00Z",
			),
		).toBe("2027-01-15T15:00:00.000Z");
		expect(
			next({ kind: "monthly_last_day", time: "17:00" }, "2027-02-01T00:00:00Z"),
		).toBe("2027-02-28T22:00:00.000Z");
		expect(
			next({ kind: "monthly_last_day", time: "17:00" }, "2028-02-01T00:00:00Z"),
		).toBe("2028-02-29T22:00:00.000Z");
		expect(
			next(
				{ kind: "monthly_weekday", nth: "first", weekday: 1, time: "09:00" },
				"2026-12-08T00:00:00Z",
			),
		).toBe("2027-01-04T14:00:00.000Z");
		expect(
			next(
				{ kind: "monthly_weekday", nth: "last", weekday: 5, time: "15:00" },
				"2026-12-01T00:00:00Z",
			),
		).toBe("2026-12-25T20:00:00.000Z");
	});

	test("a bad zone or time gives no run (fail closed)", () => {
		expect(
			next(
				{ kind: "daily", time: "08:00" },
				"2026-12-13T00:00:00Z",
				"Mars/Base",
			),
		).toBeUndefined();
		expect(
			next({ kind: "daily", time: "8:00" }, "2026-12-13T00:00:00Z"),
		).toBeUndefined();
	});

	test("fallsOn: the fourth and the last Thursday of a month with five", () => {
		const d = Temporal.PlainDate.from("2026-12-24");
		expect(
			fallsOn(
				{ kind: "monthly_weekday", nth: "fourth", weekday: 4, time: "09:00" },
				d,
			),
		).toBe(true);
		expect(
			fallsOn(
				{ kind: "monthly_weekday", nth: "last", weekday: 4, time: "09:00" },
				d,
			),
		).toBe(false);
		expect(
			fallsOn(
				{ kind: "monthly_weekday", nth: "last", weekday: 4, time: "09:00" },
				Temporal.PlainDate.from("2026-12-31"),
			),
		).toBe(true);
	});
});

describe("missed runs are counted, not repeated", () => {
	const monday: RoutineSchedule = { kind: "weekly", days: [1], time: "08:00" };
	test("three Mondays missed while the computer was off", () => {
		expect(
			runsBetween(
				monday,
				TZ,
				at("2026-11-30T13:00:00Z"),
				at("2026-12-15T09:00:00Z"),
			),
		).toBe(3);
	});
	test("one due, none missed", () => {
		expect(
			runsBetween(
				monday,
				TZ,
				at("2026-12-14T13:00:00Z"),
				at("2026-12-14T13:00:30Z"),
			),
		).toBe(1);
	});
	test("not due yet", () => {
		expect(
			runsBetween(
				monday,
				TZ,
				at("2026-12-14T13:00:00Z"),
				at("2026-12-14T12:00:00Z"),
			),
		).toBe(0);
	});
	test("bounded", () => {
		const daily: RoutineSchedule = { kind: "daily", time: "08:00" };
		expect(
			runsBetween(
				daily,
				TZ,
				at("2020-01-01T13:00:00Z"),
				at("2026-12-14T13:00:00Z"),
			),
		).toBe(MAX_COUNTED);
	});
});

describe("the gate", () => {
	test("days sorted and once each; all seven is daily", () => {
		expect(
			checkSchedule({ kind: "weekly", days: [5, 1, 1], time: "09:00" }),
		).toEqual({
			ok: true,
			value: { kind: "weekly", days: [1, 5], time: "09:00" },
		});
		expect(
			checkSchedule({
				kind: "weekly",
				days: [0, 1, 2, 3, 4, 5, 6],
				time: "09:00",
			}),
		).toEqual({
			ok: true,
			value: { kind: "daily", time: "09:00" },
		});
	});
	test.each([
		[{ kind: "weekly", days: [], time: "09:00" }],
		[{ kind: "weekly", days: [7], time: "09:00" }],
		[{ kind: "daily", time: "9:00" }],
		[{ kind: "daily", time: "24:00" }],
		[{ kind: "daily", time: "09:00", extra: 1 }],
		[{ kind: "hourly", time: "09:00" }],
		[{ kind: "monthly_day", day: 0, time: "09:00" }],
		[{ kind: "monthly_weekday", nth: "fifth", weekday: 1, time: "09:00" }],
		["every monday"],
		[null],
	])("refused: %j", (input) => {
		expect(checkSchedule(input)).toMatchObject({
			ok: false,
			error: { code: "not_a_schedule" },
		});
	});
	test("the 30th is not in every month", () => {
		expect(
			checkSchedule({ kind: "monthly_day", day: 30, time: "09:00" }),
		).toMatchObject({
			ok: false,
			error: { code: "day_not_in_every_month" },
		});
	});
	test("sameSchedule ignores key order", () => {
		expect(
			sameSchedule(
				{ time: "09:00", days: [1], kind: "weekly" } as RoutineSchedule,
				{ kind: "weekly", days: [1], time: "09:00" },
			),
		).toBe(true);
	});
});

describe("words", () => {
	test("times", () => {
		expect(timeWords("00:30")).toBe("12:30 AM");
		expect(timeWords("08:00")).toBe("8:00 AM");
		expect(timeWords("12:00")).toBe("12:00 PM");
		expect(timeWords("16:05")).toBe("4:05 PM");
	});
	test("zones", () => {
		expect(zoneWords("America/Toronto")).toBe("Toronto time");
		expect(zoneWords("America/St_Johns")).toBe("St Johns time");
		expect(zoneWords("UTC")).toBe("UTC");
	});
	test("days in the order a week is said", () => {
		expect(
			whenWords({ kind: "weekly", days: [0, 1, 6], time: "09:00" }, TZ),
		).toBe("Every Monday, Saturday and Sunday at 9:00 AM Toronto time");
	});
});
