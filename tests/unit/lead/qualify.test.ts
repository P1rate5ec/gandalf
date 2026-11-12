import { describe, expect, it } from "vitest";
import { qualifyConstructionLead } from "../../../src/domain/lead/index.js";

describe("qualifyConstructionLead", () => {
	it("normalizes a full payload and reports nothing missing", () => {
		const result = qualifyConstructionLead({
			job_type: "  kitchen remodel ",
			location_text: " 12 Oak Ave ",
			timing_text: "this spring",
			budget_text: "around 30k",
			details: "Wants to move the sink.",
		});
		expect(result).toEqual({
			ok: true,
			value: {
				record: {
					job_type: "kitchen remodel",
					location_text: "12 Oak Ave",
					timing_text: "this spring",
					budget_text: "around 30k",
					details: "Wants to move the sink.",
				},
				missing: [],
			},
		});
	});

	const missingCases: [string, Record<string, unknown>, string[]][] = [
		["only job type", { job_type: "roof repair" }, ["location", "timing"]],
		[
			"no timing",
			{ job_type: "roof repair", location_text: "Elm St" },
			["timing"],
		],
		[
			"no location",
			{ job_type: "roof repair", timing_text: "asap" },
			["location"],
		],
		[
			"blank strings count as absent",
			{ job_type: "deck", location_text: "  ", timing_text: "" },
			["location", "timing"],
		],
	];
	it.each(missingCases)("lists missing fields: %s", (_name, input, missing) => {
		const result = qualifyConstructionLead(input);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.value.missing).toEqual(missing);
	});

	it("never invents values: absent optional fields stay absent, budget is not 'missing'", () => {
		const result = qualifyConstructionLead({ job_type: "fence" });
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(Object.keys(result.value.record)).toEqual(["job_type"]);
			expect(result.value.missing).not.toContain("budget");
		}
	});

	it("drops unknown keys instead of passing them through", () => {
		const result = qualifyConstructionLead({
			job_type: "fence",
			status: "won",
			id: "x",
		});
		expect(result.ok).toBe(true);
		if (result.ok)
			expect(Object.keys(result.value.record)).toEqual(["job_type"]);
	});

	const bad: [string, unknown][] = [
		["null", null],
		["string", "kitchen"],
		["missing job_type", {}],
		["empty job_type", { job_type: "" }],
		["whitespace job_type", { job_type: "   " }],
		["too-long job_type", { job_type: "x".repeat(121) }],
		["non-string job_type", { job_type: 7 }],
		["too-long details", { job_type: "deck", details: "x".repeat(2001) }],
		["non-string location", { job_type: "deck", location_text: 5 }],
	];
	it.each(bad)("rejects %s", (_name, input) => {
		const result = qualifyConstructionLead(input);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error.code).toBe("invalid_inquiry");
			expect(result.error.issues.length).toBeGreaterThan(0);
		}
	});

	it("accepts boundary lengths", () => {
		expect(
			qualifyConstructionLead({
				job_type: "x".repeat(120),
				details: "y".repeat(2000),
			}).ok,
		).toBe(true);
	});
});
