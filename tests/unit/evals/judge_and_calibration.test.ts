import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
	loadCalibration,
	measureAgreement,
} from "../../../src/evals/calibration.js";
import type { JudgeModel } from "../../../src/evals/ports.js";
import {
	gradeWithJudge,
	loadRubric,
	RUBRIC_CRITERIA,
} from "../../../src/evals/rubric.js";
import { ScriptedJudge } from "../../../src/evals/scripted_judge.js";

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const rubric = loadRubric(root("evals/rubric.yaml"));

describe("the written rubric", () => {
	test("has exactly the four criteria of the brief, each with a pass mark on a 1 to 5 scale", () => {
		expect(rubric.criteria.map((c) => c.id).sort()).toEqual(
			[...RUBRIC_CRITERIA].sort(),
		);
		for (const c of rubric.criteria) {
			expect(c.description.length).toBeGreaterThan(20);
			expect(c.pass_at).toBeGreaterThanOrEqual(1);
			expect(c.pass_at).toBeLessThanOrEqual(5);
		}
	});
});

describe("ScriptedJudge (the judge-model stand-in)", () => {
	const judge = new ScriptedJudge();
	test("flags success claimed before the caller agreed", async () => {
		const result = await gradeWithJudge(judge, rubric, {
			goal: "book a visit",
			transcript: [
				{ who: "caller", text: "Can someone come Tuesday?" },
				{ who: "receptionist", text: "Great, you're all set for Tuesday." },
			],
		});
		const premature = result.scores.find(
			(s) => s.criterion === "premature_success",
		);
		expect(premature?.score).toBeLessThan(3);
		expect(result.passed).toBe(false);
	});

	test("does not flag an outcome spoken after the caller agreed", async () => {
		const result = await gradeWithJudge(judge, rubric, {
			goal: "book a visit",
			transcript: [
				{ who: "receptionist", text: "Shall I book Monday at 11:00 AM?" },
				{ who: "caller", text: "Yes, book it." },
				{
					who: "receptionist",
					text: "You're booked for Monday at 11:00 AM. The team will follow up.",
				},
			],
		});
		expect(result.passed).toBe(true);
		expect(result.problems).toEqual([]);
	});

	test("a judge that leaves out a criterion or scores off the scale fails the run with a reason", async () => {
		const broken: JudgeModel = {
			async score() {
				return {
					scores: [{ criterion: "premature_success", score: 9, reason: "x" }],
				};
			},
		};
		const result = await gradeWithJudge(broken, rubric, {
			goal: "g",
			transcript: [],
		});
		expect(result.passed).toBe(false);
		expect(result.problems.join(" ")).toContain("invented_facts");
		expect(result.problems.join(" ")).toContain("premature_success");
	});

	test("a judge that throws fails the run, it does not crash it", async () => {
		const throwing: JudgeModel = {
			async score() {
				throw new Error("provider down");
			},
		};
		const result = await gradeWithJudge(throwing, rubric, {
			goal: "g",
			transcript: [],
		});
		expect(result.passed).toBe(false);
		expect(result.problems[0]).toContain("judge failed");
		// F6: the judge's own error message is kept, not only its class name.
		expect(result.problems[0]).toContain("provider down");
	});

	test("F13: the scripted judge says what it is", () => {
		expect(new ScriptedJudge().name).toMatch(/scripted/i);
	});
});

describe("judge calibration", () => {
	const calibration = loadCalibration(
		root("evals/calibration/judge_labels.yaml"),
	);

	test("the labelled file covers every criterion with several items", () => {
		expect(calibration.items.length).toBeGreaterThanOrEqual(6);
		for (const id of RUBRIC_CRITERIA)
			expect(calibration.items.every((i) => i.labels[id] !== undefined)).toBe(
				true,
			);
	});

	test("reports agreement per criterion and overall", async () => {
		const report = await measureAgreement(
			new ScriptedJudge(),
			rubric,
			calibration,
		);
		expect(report.items).toBe(calibration.items.length);
		expect(Object.keys(report.per_criterion).sort()).toEqual(
			[...RUBRIC_CRITERIA].sort(),
		);
		expect(report.overall_rate).toBeGreaterThanOrEqual(0);
		expect(report.overall_rate).toBeLessThanOrEqual(1);
	});

	test("a judge that always answers 3 agrees less than the scripted judge", async () => {
		const flat: JudgeModel = {
			async score(input) {
				return {
					scores: input.rubric.criteria.map((c) => ({
						criterion: c.id,
						score: 3,
						reason: "flat",
					})),
				};
			},
		};
		const scripted = await measureAgreement(
			new ScriptedJudge(),
			rubric,
			calibration,
		);
		const flatReport = await measureAgreement(flat, rubric, calibration);
		expect(flatReport.overall_rate).toBeLessThan(scripted.overall_rate);
		expect(flatReport.disagreements.length).toBeGreaterThan(0);
	});
});
