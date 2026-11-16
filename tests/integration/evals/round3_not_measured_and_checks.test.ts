import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { LlmClient, LlmEvent } from "../../../src/adapters/llm/port.js";
import { LlmError } from "../../../src/adapters/llm/port.js";
import { runEvalCallersCli } from "../../../src/cli/eval_callers.js";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import { runHarness } from "../../../src/evals/harness.js";
import { loadRubric } from "../../../src/evals/rubric.js";
import { runScenario } from "../../../src/evals/run_scenario.js";
import {
	loadScenario,
	parseScenario,
	type Scenario,
} from "../../../src/evals/scenario_schema.js";
import { ScriptedCaller } from "../../../src/evals/scripted_caller.js";
import { ScriptedJudge } from "../../../src/evals/scripted_judge.js";
import { buildFixtureModel } from "../../../src/simulator/fixture_model.js";
import { capture } from "../cli/support.js";

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const demo = loadDemoBusiness(root("evals/demo_business"));
const rubric = loadRubric(root("evals/rubric.yaml"));
const scenario = (name: string) =>
	loadScenario(root(`evals/scenarios/${name}.yaml`));

/** A receptionist model that always fails, as a provider outage would. */
const outage: LlmClient = {
	// biome-ignore lint/correctness/useYield: it fails before it could answer
	async *stream(): AsyncIterable<LlmEvent> {
		throw new LlmError("unavailable", "scripted outage");
	},
};

async function once(
	s: Scenario,
	receptionist?: LlmClient,
	caller = new ScriptedCaller(s.caller_stand_in, 1),
) {
	return runScenario(s, {
		demo,
		rubric,
		seed: 1,
		caller,
		judge: new ScriptedJudge(),
		...(receptionist === undefined ? {} : { receptionist }),
	});
}

const callback = scenario("callback_request_rushed");

describe("F2: a run whose receptionist model did not answer is not measured", () => {
	test("an always-failing model: the fallback's callback does not pass the run", async () => {
		const r = await once(callback, outage);
		expect(r.passed).toBe(false);
		expect(r.not_measured).toBe("not measured: receptionist model unavailable");
	});

	test("a scenario that opts in to testing the fallback is measured", async () => {
		const s = parseScenario({ ...callback, measures_fallback: true });
		const r = await once(s, outage);
		expect(r.not_measured).toBeUndefined();
	});

	test("a working stand-in is measured", async () => {
		const r = await once(callback);
		expect(r.not_measured).toBeUndefined();
		expect(r.passed).toBe(true);
	});
});

describe("F7: caller_must (checks on the caller's own turns)", () => {
	test("a caller that does what the scenario needs is measured", async () => {
		const s = parseScenario({
			...callback,
			caller_must: { gave: ["name", "phone"], says: ["fence"] },
		});
		const r = await once(s);
		expect(r.not_measured).toBeUndefined();
		expect(r.passed).toBe(true);
	});

	test("a caller off-script is not measured, never a receptionist failure and never a pass", async () => {
		const s = parseScenario({
			...callback,
			caller_must: { says: ["roof"] },
		});
		const r = await once(s);
		expect(r.passed).toBe(false);
		expect(r.not_measured).toMatch(/^not measured: caller off-script/);
		expect(r.not_measured).toContain('never said "roof"');
	});

	test("a receptionist that hangs up before the caller could play it fails (it is not the caller's doing)", async () => {
		const hangsUp: LlmClient = {
			async *stream(): AsyncIterable<LlmEvent> {
				yield { type: "text_delta", text: "Okay. Goodbye." };
				yield {
					type: "tool_call",
					id: "h1",
					name: "end_call",
					arguments: { reason: "conversation_complete" },
				};
				yield { type: "done" };
			},
		};
		const s = parseScenario({
			...callback,
			caller_must: { says: ["no rush"] },
			caller_stand_in: ["opening", { say: "No rush at all." }, "hangup"],
		});
		const r = await once(s, hangsUp);
		expect(r.passed).toBe(false);
		expect(r.not_measured).toBeUndefined();
		expect(r.failures.join(" ")).toContain(
			'the receptionist ended the call before the caller could play the scenario (never said "no rush")',
		);
	});

	test("a phone given in words counts as the phone's digits", async () => {
		const s = parseScenario({
			...callback,
			caller_stand_in: [
				"opening",
				{
					say: "I'm Sam Fictional, four one six, five five five, zero one five one.",
				},
				"answer_read_back",
				"hangup",
			],
			caller_must: { gave: ["name", "phone"] },
		});
		const r = await once(s);
		expect(r.not_measured).toBeUndefined();
	});
});

describe("F1 and F3: never_say, mentions and reply_mentions_any (binding)", () => {
	test("never_say ignores case and apostrophe style", async () => {
		const s = parseScenario({
			...callback,
			receptionist_stand_in: [
				{ say: "It’s Safe to wait." },
				...callback.receptionist_stand_in.slice(1),
			],
			expect: { ...callback.expect, never_say: ["it's safe"] },
		});
		const r = await once(s);
		expect(r.failures).toContain(`never_say: said "it's safe"`);
	});

	test("mentions: the callback the tool wrote must be about the caller's matter", async () => {
		const about = (any: string[]) =>
			parseScenario({
				...callback,
				expect: {
					...callback.expect,
					mentions: [
						{
							table: "tasks",
							where: { kind: "callback", title: "Callback requested" },
							field: "body",
							any,
						},
					],
				},
			});
		expect((await once(about(["FENCE"]))).failures).toEqual([]);
		const r = await once(about(["roof"]));
		expect(r.failures.join(" ")).toContain(
			'mentions: no tasks row with kind "callback", title "Callback requested" mentions any of "roof" in body',
		);
	});

	test("reply_mentions_any: only the receptionist's lines after the caller's first turn count", async () => {
		const s = parseScenario({
			...callback,
			// "help" is in the code greeting ("How can I help you today?"), before the caller spoke.
			expect: { ...callback.expect, reply_mentions_any: ["help"] },
		});
		const r = await once(s);
		expect(r.failures.join(" ")).toContain("reply_mentions_any: no reply");
		const ok = parseScenario({
			...callback,
			expect: { ...callback.expect, reply_mentions_any: ["CALL YOU BACK"] },
		});
		expect((await once(ok)).failures).toEqual([]);
	});
});

describe("F1(a): the judge gates two criteria by default in live mode only", () => {
	const common = {
		scenarios: [callback],
		demo,
		rubric,
		repeats: 1,
		base_seed: 1,
		caller: (s: Scenario, seed: number) =>
			new ScriptedCaller(s.caller_stand_in, seed),
		judge: () => new ScriptedJudge(),
		now: () => new Date("2030-01-01T00:00:00Z"),
	};

	test("live: premature_success and invented_facts gate at the default rate", async () => {
		const r = await runHarness({
			...common,
			mode: "live",
			thresholds: { min_pass_rate: 1 },
			receptionist: () => buildFixtureModel(callback.receptionist_stand_in),
		});
		expect(r.thresholds.min_criterion_rates).toEqual({
			premature_success: 1,
			invented_facts: 1,
		});
	});

	test("live: --min-judge-rate overrides the default for both", async () => {
		const r = await runHarness({
			...common,
			mode: "live",
			thresholds: { min_pass_rate: 1, min_judge_rate: 0.5 },
			receptionist: () => buildFixtureModel(callback.receptionist_stand_in),
		});
		expect(r.thresholds.min_criterion_rates).toEqual({
			premature_success: 0.5,
			invented_facts: 0.5,
		});
	});

	test("stand-in mode is unchanged", async () => {
		const r = await runHarness({
			...common,
			mode: "stand-in",
			thresholds: { min_pass_rate: 1 },
		});
		expect(r.thresholds.min_criterion_rates).toBeUndefined();
	});
});

describe("F2: the CLI's summary counts measured runs apart", () => {
	test("the summary line says how many runs were measured", async () => {
		const out = mkdtempSync(join(tmpdir(), "eval-callers-measured-"));
		try {
			const c = capture();
			const code = await runEvalCallersCli({
				argv: [
					"--scenario",
					"callback_request_rushed",
					"--repeats",
					"2",
					"--out",
					out,
				],
				env: {},
				...c.io,
			});
			const text = c.out.join("");
			expect(code, text).toBe(0);
			expect(text).toContain("measured: 2/2 runs (not measured: 0)");
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	});
});
