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

describe("calibration completeness and deadline (review fix F1)", () => {
	const calibration = loadCalibration(
		root("evals/calibration/judge_labels.yaml"),
	);
	/** Answers every item with its own labels: full agreement whenever it answers. */
	const perfect = (
		fail: (index: number) => boolean,
		delayMs = 0,
	): JudgeModel => {
		let i = -1;
		return {
			name: "perfect",
			async score(input, signal) {
				i += 1;
				const index = i;
				if (delayMs > 0)
					await new Promise<void>((resolve, reject) => {
						const t = setTimeout(resolve, delayMs);
						signal?.addEventListener("abort", () => {
							clearTimeout(t);
							reject(new Error("aborted"));
						});
					});
				if (fail(index)) throw new Error("unusable");
				const item = calibration.items.find(
					(c) =>
						c.goal === input.goal &&
						JSON.stringify(c.transcript) === JSON.stringify(input.transcript),
				);
				return {
					scores: input.rubric.criteria.map((c) => ({
						criterion: c.id,
						score: item?.labels[c.id as (typeof RUBRIC_CRITERIA)[number]] ?? 3,
						reason: "label",
					})),
				};
			},
		};
	};

	test("an item the judge did not answer is listed as unjudged and the report is incomplete", async () => {
		const report = await measureAgreement(
			perfect((i) => i === calibration.items.length - 1),
			rubric,
			calibration,
		);
		expect(report.complete).toBe(false);
		expect(report.unjudged).toEqual([calibration.items.at(-1)?.id]);
		// The agreement rate alone would still look high; the incompleteness is what must gate.
		expect(report.overall_rate).toBeGreaterThan(0.8);
	});

	test("every item answered is complete", async () => {
		const report = await measureAgreement(
			perfect(() => false),
			rubric,
			calibration,
		);
		expect(report.complete).toBe(true);
		expect(report.unjudged).toEqual([]);
		expect(report.overall_rate).toBe(1);
	});

	test("once the run is stopped no further item is asked, and the rest are unjudged", async () => {
		let asked = 0;
		const judge = perfect(() => false);
		const counting: JudgeModel = {
			name: "counting",
			score: (input, signal) => {
				asked += 1;
				return judge.score(input, signal);
			},
		};
		const report = await measureAgreement(counting, rubric, calibration, {
			stopped: () => asked >= 3,
		});
		expect(asked).toBe(3);
		expect(report.complete).toBe(false);
		expect(report.unjudged).toHaveLength(calibration.items.length - 3);
	});

	test("each judgement gets the deadline it is given, not a fixed 30 s", async () => {
		const slow = await measureAgreement(
			perfect(() => false, 60),
			rubric,
			calibration,
			{
				timeout_ms: 5,
			},
		);
		expect(slow.complete).toBe(false);
		expect(slow.unjudged).toHaveLength(calibration.items.length);
		const patient = await measureAgreement(
			perfect(() => false, 20),
			rubric,
			calibration,
			{ timeout_ms: 2000 },
		);
		expect(patient.complete).toBe(true);
	});
});
