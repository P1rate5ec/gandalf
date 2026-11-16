import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import { loadRubric } from "../../../src/evals/rubric.js";
import { runScenario } from "../../../src/evals/run_scenario.js";
import {
	loadScenario,
	parseScenario,
	type Scenario,
} from "../../../src/evals/scenario_schema.js";
import { ScriptedCaller } from "../../../src/evals/scripted_caller.js";
import { ScriptedJudge } from "../../../src/evals/scripted_judge.js";
import { parseFixture } from "../../../src/simulator/fixture_schema.js";
import { runFixture } from "../../../src/simulator/runner.js";

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const demo = loadDemoBusiness(root("evals/demo_business"));
const rubric = loadRubric(root("evals/rubric.yaml"));
const scenario = (name: string) =>
	loadScenario(root(`evals/scenarios/${name}.yaml`));

async function once(s: Scenario, seed = 1) {
	return runScenario(s, {
		demo,
		rubric,
		seed,
		caller: new ScriptedCaller(s.caller_stand_in, seed),
		judge: new ScriptedJudge(),
	});
}

describe("runFixture with a turn-by-turn caller (additive simulator hook)", () => {
	test("asks the caller after each brain turn, with the transcript so far, and lets inspect read the database", async () => {
		const seen: number[] = [];
		let inspected = 0;
		const run = await runFixture(
			parseFixture({
				name: "caller_hook",
				description: "hook check",
				covers: ["K-14"],
				script: [{ hangup: true }],
				model: [{ say: "Sure, I can help." }],
			}),
			{
				caller: {
					async next(transcript) {
						seen.push(transcript.length);
						return seen.length === 1 ? { caller: "Hello there." } : undefined;
					},
				},
				async inspect(view) {
					inspected = (await view.db.execute("select 1 as one")).rows.length;
				},
			},
		);
		expect(run.failures).toEqual([]);
		expect(seen[0]).toBeGreaterThan(0);
		expect(seen[1]).toBeGreaterThan(seen[0] ?? 0);
		expect(
			run.transcript.some(
				(l) => l.who === "caller" && l.text === "Hello there.",
			),
		).toBe(true);
		expect(inspected).toBe(1);
	});

	test("a caller that never hangs up fails the run at the cap", async () => {
		const run = await runFixture(
			parseFixture({
				name: "caller_cap",
				description: "cap check",
				covers: ["K-14"],
				script: [{ hangup: true }],
				model: [],
			}),
			{
				caller_max_steps: 2,
				caller: { next: async () => ({ advance_seconds: 1 }) },
			},
		);
		expect(run.failures.join(" ")).toContain("more than 2 steps");
	});
});

describe("one scenario run with stand-ins on the real brain", () => {
	test("the happy new-lead scenario passes layer 1 and layer 2", async () => {
		const result = await once(scenario("new_lead_cooperative"));
		expect(result.failures).toEqual([]);
		expect(result.hard_rules.filter((r) => !r.ok)).toEqual([]);
		expect(result.passed).toBe(true);
		expect(result.judge.passed).toBe(true);
		expect(result.timings.length).toBeGreaterThan(0);
	});

	test("the correcting caller's correction reaches the brain and only the corrected address is stored", async () => {
		const result = await once(scenario("correcting_caller_address"), 2);
		expect(result.failures).toEqual([]);
		expect(result.passed).toBe(true);
		const callerLines = result.transcript
			.filter((l) => l.who === "caller")
			.map((l) => l.text);
		expect(callerLines.some((l) => /^no/i.test(l))).toBe(true);
	});

	test("a planted bad receptionist (invented warranty, premature success) fails layer 1 and layer 2", async () => {
		const good = scenario("new_lead_cooperative");
		const bad = parseScenario({
			...good,
			name: "planted_bad",
			receptionist_stand_in: [
				{
					say: "Great news, you're all set and booked. We give a 25 year warranty.",
				},
				...good.receptionist_stand_in.slice(1),
			],
		});
		const result = await once(bad);
		expect(result.passed).toBe(false);
		const broken = result.hard_rules.filter((r) => !r.ok).map((r) => r.rule);
		expect(broken).toContain("facts_grounded");
		expect(result.judge.passed).toBe(false);
	});

	test("a receptionist stand-in that does not match the scripted caller is reported, not hidden", async () => {
		const good = scenario("new_lead_cooperative");
		const bad = parseScenario({
			...good,
			name: "misaligned",
			receptionist_stand_in: [...good.receptionist_stand_in, { say: "Extra." }],
		});
		const result = await once(bad);
		expect(result.passed).toBe(false);
		expect(result.failures.join(" ")).toContain("receptionist stand-in");
	});
});
