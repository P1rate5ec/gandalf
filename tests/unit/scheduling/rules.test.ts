import { describe, expect, it } from "vitest";
import { validateRules } from "../../../src/domain/scheduling/index.js";
import { expectErr } from "../../support/narrow.js";
import { makeRules } from "./fixtures.js";

describe("validateRules", () => {
	it("accepts well-formed rules", () => {
		const rules = makeRules();
		expect(validateRules(rules)).toEqual({ ok: true, value: rules });
	});

	it("accepts several non-overlapping windows on one day", () => {
		const rules = makeRules({
			weekly: [
				{ day: 1, start: "09:00", end: "12:00" },
				{ day: 1, start: "13:00", end: "17:00" },
			],
		});
		expect(validateRules(rules).ok).toBe(true);
	});

	const bad: [string, Parameters<typeof makeRules>[0], string][] = [
		["unknown timezone", { timezone: "Mars/Olympus" }, "invalid_timezone"],
		["empty timezone", { timezone: "" }, "invalid_timezone"],
		[
			"start equals end",
			{ weekly: [{ day: 1, start: "09:00", end: "09:00" }] },
			"invalid_window",
		],
		[
			"start after end",
			{ weekly: [{ day: 1, start: "12:00", end: "09:00" }] },
			"invalid_window",
		],
		[
			"bad time format",
			{ weekly: [{ day: 1, start: "9:00", end: "12:00" }] },
			"invalid_window",
		],
		[
			"hour 24",
			{ weekly: [{ day: 1, start: "09:00", end: "24:00" }] },
			"invalid_window",
		],
		[
			"day 7",
			{ weekly: [{ day: 7, start: "09:00", end: "12:00" }] },
			"invalid_window",
		],
		[
			"day -1",
			{ weekly: [{ day: -1, start: "09:00", end: "12:00" }] },
			"invalid_window",
		],
		[
			"overlapping windows",
			{
				weekly: [
					{ day: 2, start: "09:00", end: "12:00" },
					{ day: 2, start: "11:00", end: "14:00" },
				],
			},
			"overlapping_windows",
		],
		["window shorter than a slot", { slot_minutes: 240 }, "invalid_window"],
		["zero slot minutes", { slot_minutes: 0 }, "invalid_slot_minutes"],
		["fractional slot minutes", { slot_minutes: 22.5 }, "invalid_slot_minutes"],
		["slot longer than a day", { slot_minutes: 1441 }, "invalid_slot_minutes"],
		["negative buffer", { buffer_minutes: -5 }, "invalid_setting"],
		["negative lead", { min_lead_minutes: -1 }, "invalid_setting"],
		["zero horizon", { max_days_ahead: 0 }, "invalid_setting"],
		["impossible date", { closed_dates: ["2026-02-30"] }, "invalid_date"],
		["wrong date format", { closed_dates: ["11/17/2026"] }, "invalid_date"],
	];
	it.each(bad)("rejects %s", (_name, overrides, code) => {
		const result = validateRules(makeRules(overrides));
		expect(expectErr(result).error.code).toBe(code);
	});

	it("allows an empty weekly list (no windows means no slots, not an error)", () => {
		expect(validateRules(makeRules({ weekly: [] })).ok).toBe(true);
	});
});
