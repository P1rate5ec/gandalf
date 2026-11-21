// The run plan (VLR-14): how many calls a run makes, which of them withhold their number, and
// the caller id each of the others carries. The ids come from the range reserved for fiction
// (555-0100 to 555-0199) and every one must be a number the brain keeps as a caller id: a number
// it discarded would land in the withheld bucket, which is the defect this plan exists to end.
import { describe, expect, test } from "vitest";
import { callerIdOrNull } from "../../../src/services/caller_id.js";
import {
	CALLER_ID_AREA_CODES,
	CALLER_ID_POOL,
	callerIdsFor,
	fictionalCallerId,
	planRun,
} from "../../../src/voice_loop/run_plan.js";
import { HARNESS_SCRIPTS } from "../../../src/voice_loop/scripts/index.js";

const numbered = {};
const withheld = { caller_id: "withheld" as const };

describe("the fictional caller ids", () => {
	test("the pool is 100 numbers in each of 20 area codes: 2000 distinct ids", () => {
		expect(CALLER_ID_AREA_CODES).toHaveLength(20);
		expect(new Set(CALLER_ID_AREA_CODES).size).toBe(20);
		expect(CALLER_ID_POOL).toBe(2000);
		const all = Array.from({ length: CALLER_ID_POOL }, (_, i) =>
			fictionalCallerId(i),
		);
		expect(new Set(all).size).toBe(2000);
	});

	test("every id is +1, an area code, 555 and 0100 to 0199, in order", () => {
		expect(fictionalCallerId(0)).toBe(`+1${CALLER_ID_AREA_CODES[0]}5550100`);
		expect(fictionalCallerId(99)).toBe(`+1${CALLER_ID_AREA_CODES[0]}5550199`);
		expect(fictionalCallerId(100)).toBe(`+1${CALLER_ID_AREA_CODES[1]}5550100`);
		expect(fictionalCallerId(1999)).toBe(
			`+1${CALLER_ID_AREA_CODES[19]}5550199`,
		);
		for (let i = 0; i < CALLER_ID_POOL; i++)
			expect(fictionalCallerId(i)).toMatch(/^\+1[2-9]\d{2}55501\d{2}$/);
	});

	test("the brain keeps every one of them as a caller id (none falls into the withheld bucket)", () => {
		for (let i = 0; i < CALLER_ID_POOL; i++) {
			const id = fictionalCallerId(i);
			expect(callerIdOrNull(id)).toBe(id);
		}
	});

	test("no id is a number a harness script dictates (area code 416 is left out)", () => {
		expect(CALLER_ID_AREA_CODES).not.toContain("416");
	});

	test.each([-1, 2000, 1.5, Number.NaN])("outside the pool: %s", (ordinal) => {
		expect(() => fictionalCallerId(ordinal)).toThrow(RangeError);
	});
});

describe("the plan", () => {
	test("calls are scripts times passes; a withheld script is one withheld call per pass", () => {
		expect(planRun([withheld, numbered, numbered], 4)).toEqual({
			calls: 12,
			withheld: 4,
			numbered: 8,
		});
		expect(planRun([numbered], 1)).toEqual({
			calls: 1,
			withheld: 0,
			numbered: 1,
		});
	});

	test("the harness scripts: exactly one withholds its number, so --repeat 10 is 70 calls, 10 withheld and 60 with a number", () => {
		expect(
			HARNESS_SCRIPTS.filter((s) => s.caller_id === "withheld").map(
				(s) => s.name,
			),
		).toEqual(["plain_enquiry"]);
		expect(planRun(HARNESS_SCRIPTS, 10)).toEqual({
			calls: 70,
			withheld: 10,
			numbered: 60,
		});
	});

	test("a repeat that is not a whole number above zero is refused", () => {
		for (const repeat of [0, -1, 1.5, Number.NaN])
			expect(() => planRun([numbered], repeat)).toThrow(RangeError);
	});
});

describe("the caller id of each call, in play order (pass by pass)", () => {
	test("a withheld script gets null; every other call gets the next id, never one twice", () => {
		const ids = callerIdsFor([withheld, numbered, numbered], 3);
		expect(ids).toEqual([
			null,
			fictionalCallerId(0),
			fictionalCallerId(1),
			null,
			fictionalCallerId(2),
			fictionalCallerId(3),
			null,
			fictionalCallerId(4),
			fictionalCallerId(5),
		]);
	});

	test("the same plan gives the same ids every time", () => {
		expect(callerIdsFor(HARNESS_SCRIPTS, 10)).toEqual(
			callerIdsFor(HARNESS_SCRIPTS, 10),
		);
		const given = callerIdsFor(HARNESS_SCRIPTS, 10).filter((id) => id !== null);
		expect(given).toHaveLength(60);
		expect(new Set(given).size).toBe(60);
	});

	test("a base overrides the pool: the ids count up from it", () => {
		expect(
			callerIdsFor([numbered, withheld, numbered], 2, "+12025550198"),
		).toEqual([
			"+12025550198",
			null,
			"+12025550199",
			"+12025550200",
			null,
			"+12025550201",
		]);
	});

	test("a base that is not E.164 in form, or whose ids would grow a digit, is refused", () => {
		for (const base of [
			"2025550100",
			"+0125550100",
			"+1202555",
			"+1 202 555 0100",
			"",
		])
			expect(() => callerIdsFor([numbered], 1, base)).toThrow(RangeError);
		expect(() => callerIdsFor([numbered], 2, "+99999999")).toThrow(RangeError);
		expect(callerIdsFor([numbered], 1, "+99999999")).toEqual(["+99999999"]);
	});

	test("more numbered calls than the pool holds is refused, with or without a base", () => {
		expect(callerIdsFor([numbered], 2000)).toHaveLength(2000);
		expect(() => callerIdsFor([numbered], 2001)).toThrow(RangeError);
		expect(() => callerIdsFor([numbered], 2001, "+12025550100")).toThrow(
			RangeError,
		);
		// Withheld calls take no id, so they do not count against the pool.
		expect(callerIdsFor([withheld], 2001)).toHaveLength(2001);
	});
});
