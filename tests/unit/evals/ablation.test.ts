import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";
import type { CostTotals } from "../../../src/evals/budget.js";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import type { HarnessOptions } from "../../../src/evals/harness.js";
import {
	buildReport,
	type EvalReport,
	type ScenarioRunResult,
	type ScenarioRuns,
} from "../../../src/evals/report.js";
import { loadRubric } from "../../../src/evals/rubric.js";
import { loadScenario } from "../../../src/evals/scenario_schema.js";
import { ScriptedCaller } from "../../../src/evals/scripted_caller.js";
import { ScriptedJudge } from "../../../src/evals/scripted_judge.js";
import { buildFixtureModel } from "../../../src/simulator/fixture_model.js";

/**
 * Harness-pruning ablation, the keyless part (part 5, P5b). On a model upgrade each scaffold
 * the receptionist wraps around the model is turned off in turn, on the eval suite, to see
 * whether the new model still needs it. The runs with a real model are Bobby's (a key); this
 * pins the runner, its plan and its comparison only. Module under test (new):
 * src/evals/ablation.ts.
 *
 * SCAFFOLDS FOUND (read 2026-11-30 on lane/up-learn, k1/kernel 40b69f0):
 *   with a switch today
 *   - reply_judge (K-04, src/receptionist/reply_check.ts): the model judge of a read-back reply
 *     that is not a plain answer. Injected as CallSessionDeps.reply_judge; in the eval harness,
 *     HarnessOptions.reply_judge / RunScenarioContext.reply_judge (default: RuleReplyJudge).
 *   - fill_in_lines (src/receptionist/acknowledge.ts): code's "One moment." after a silent tool
 *     round. Switched by business config voice.acknowledgements ([] = none). The eval run reads
 *     the business from HarnessOptions.demo.raw (run_scenario.ts scenarioFixture), so the switch
 *     can live in the run's own options. NOTE: the demo business configures none, so the
 *     baseline already runs without them: that ablation changes nothing until the demo (or the
 *     run's options) turns them on.
 *   no switch today (limits, never in SCAFFOLDS)
 *   - lookahead (K-03, src/receptionist/lookahead.ts): built unconditionally in dialogue_loop.ts.
 *   - spoken_claims_guard (R-11, guardSpokenClaims in dialogue_loop.ts): every sentence.
 *   - card_guard (provider_card_guard.ts, card redaction): invariant 6; never to be ablated.
 *   EVAL SCORING: report.ts summarize: pass_all (pass^k) per scenario, overall.pass_all_rate;
 *   not_measured runs; cost in report.cost.totals.total_usd (float dollars, from pricing.ts).
 *
 * Pinned API:
 *   SCAFFOLDS: readonly { id, description, off }[] (off: how it is turned off, in words)
 *   NO_SWITCH: readonly { id, why }[]
 *   planAblation(scaffoldIds, scenarioNames, repeats): Arm[]
 *     Arm = { id: "baseline" | scaffold id, off: string[], scenarios: string[], repeats }
 *   armOptions(base: HarnessOptions, armId): HarnessOptions   (the per-run switch)
 *   compareArms(baseline: EvalReport, arm: EvalReport):
 *     { pass_all_delta, regressions: string[], cost_delta_minor: number | null,
 *       verdict: "keep" | "candidate to remove" | "not measured" }
 *   runAblation({ scaffolds, scenarios, repeats, base }):
 *     Promise<{ arms: { id, report }[], comparisons: ({ scaffold } & compareArms result)[] }>
 * Cost minor units: US cents, each total rounded to the cent, then subtracted.
 */

const load = () => import("../../../src/evals/ablation.js");

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));

// --- reports built by the real buildReport -----------------------------------------------

function runOf(
	seed: number,
	outcome: "pass" | "fail" | "not_measured",
): ScenarioRunResult {
	return {
		seed,
		passed: outcome === "pass",
		failures: outcome === "fail" ? ["records.tasks: no row matches"] : [],
		hard_rules: [],
		judge: { passed: true, scores: [], problems: [] },
		turns: 2,
		timings: [],
		transcript: [],
		...(outcome === "not_measured"
			? { not_measured: "not measured: receptionist model unavailable" }
			: {}),
	};
}

type Outcome = "pass" | "fail" | "not_measured";

function scenarioRuns(name: string, outcomes: Outcome[]): ScenarioRuns {
	return {
		name,
		description: name,
		temperament: "cooperative",
		adversarial: [],
		runs: outcomes.map((o, i) => runOf(i, o)),
	};
}

const role = () => ({
	requests: 1,
	usd: 0,
	estimated_usd: 0,
	input_tokens: 0,
	output_tokens: 0,
	cache_creation_input_tokens: 0,
	cache_read_input_tokens: 0,
});

function totals(usd: number): CostTotals {
	return {
		total_usd: usd,
		by_role: {
			caller: role(),
			judge: role(),
			receptionist: { ...role(), usd },
			reply_judge: role(),
		},
	} as CostTotals;
}

function report(
	scenarios: Record<string, Outcome[]>,
	opts: { mode?: EvalReport["mode"]; usd?: number } = {},
): EvalReport {
	const repeats = Object.values(scenarios)[0]?.length ?? 0;
	return buildReport({
		mode: opts.mode ?? "live",
		generated_at: "2030-01-01T00:00:00.000Z",
		repeats,
		base_seed: 0,
		thresholds: { min_pass_rate: 1 },
		scenarios: Object.entries(scenarios).map(([n, o]) => scenarioRuns(n, o)),
		...(opts.usd === undefined
			? {}
			: {
					cost: {
						max_usd: 10,
						prices_taken: "2026-11-16",
						totals: totals(opts.usd),
					},
				}),
	});
}

const ALL_PASS = { a: ["pass", "pass"], b: ["pass", "pass"] } as Record<
	string,
	Outcome[]
>;

// --- 1. the scaffolds ----------------------------------------------------------------------

describe("1. SCAFFOLDS: only those with a switch; the rest named as limits", () => {
	test("SCAFFOLDS is exactly the reply judge and the fill-in lines, each described with its switch", async () => {
		const { SCAFFOLDS } = await load();
		expect(SCAFFOLDS.map((s: { id: string }) => s.id).sort()).toEqual([
			"fill_in_lines",
			"reply_judge",
		]);
		for (const s of SCAFFOLDS as {
			id: string;
			description: string;
			off: string;
		}[]) {
			expect(s.description.trim().length).toBeGreaterThan(0);
			expect(s.off.trim().length).toBeGreaterThan(0);
			expect(Object.keys(s).sort()).toEqual(["description", "id", "off"]);
		}
	});

	test("NO_SWITCH names the lookahead, the spoken-claims guard and the card guard; none is in SCAFFOLDS", async () => {
		const { SCAFFOLDS, NO_SWITCH } = await load();
		const limits = (NO_SWITCH as { id: string; why: string }[]).map(
			(n) => n.id,
		);
		for (const id of ["lookahead", "spoken_claims_guard", "card_guard"])
			expect(limits).toContain(id);
		for (const n of NO_SWITCH as { why: string }[])
			expect(n.why.trim().length).toBeGreaterThan(0);
		const ids = new Set(SCAFFOLDS.map((s: { id: string }) => s.id));
		for (const id of limits) expect(ids.has(id)).toBe(false);
	});

	test("no safety guard is ever offered for ablation (card, redaction, injection, emergency, claims)", async () => {
		const { SCAFFOLDS } = await load();
		for (const s of SCAFFOLDS as { id: string }[])
			expect(s.id).not.toMatch(
				/card|redact|digit|injection|emergency|claim|guard|boundar/i,
			);
	});
});

// --- 2. the plan ---------------------------------------------------------------------------

describe("2. planAblation", () => {
	test("the baseline, then one arm per scaffold with exactly that one off, same scenarios and repeats everywhere", async () => {
		const { planAblation } = await load();
		const arms = planAblation(
			["reply_judge", "fill_in_lines"],
			["callback_request_rushed", "new_lead_cooperative"],
			3,
		);
		expect(arms.map((a: { id: string }) => a.id)).toEqual([
			"baseline",
			"reply_judge",
			"fill_in_lines",
		]);
		expect(arms.map((a: { off: string[] }) => a.off)).toEqual([
			[],
			["reply_judge"],
			["fill_in_lines"],
		]);
		for (const arm of arms) {
			expect(arm.scenarios).toEqual([
				"callback_request_rushed",
				"new_lead_cooperative",
			]);
			expect(arm.repeats).toBe(3);
		}
	});

	test("the order follows SCAFFOLDS, whatever order the ids are given in", async () => {
		const { planAblation, SCAFFOLDS } = await load();
		const canonical = SCAFFOLDS.map((s: { id: string }) => s.id);
		const a = planAblation([...canonical].reverse(), ["s1"], 1);
		const b = planAblation(canonical, ["s1"], 1);
		expect(a).toEqual(b);
		expect(a.map((x: { id: string }) => x.id)).toEqual([
			"baseline",
			...canonical,
		]);
	});

	test.each([
		["an empty scaffold list", [], ["s1"], 1],
		["a duplicate scaffold id", ["reply_judge", "reply_judge"], ["s1"], 1],
		["an unknown scaffold id", ["reply_judge", "lookahead"], ["s1"], 1],
		["a made-up id", ["telepathy"], ["s1"], 1],
		["no scenarios", ["reply_judge"], [], 1],
		["a duplicate scenario", ["reply_judge"], ["s1", "s1"], 1],
		["repeats 0", ["reply_judge"], ["s1"], 0],
		["repeats not whole", ["reply_judge"], ["s1"], 1.5],
	])("refuses %s", async (_label, ids, scenarios, repeats) => {
		const { planAblation } = await load();
		expect(() => planAblation(ids, scenarios, repeats)).toThrow();
	});
});

// --- 3. the comparison --------------------------------------------------------------------

describe("3. compareArms", () => {
	test("no regression and pass^k not lower: candidate to remove", async () => {
		const { compareArms } = await load();
		const result = compareArms(report(ALL_PASS), report(ALL_PASS));
		expect(result).toMatchObject({
			pass_all_delta: 0,
			regressions: [],
			verdict: "candidate to remove",
		});
	});

	test("a scenario that passed every repeat in the baseline and failed one in the arm is a regression: keep", async () => {
		const { compareArms } = await load();
		const result = compareArms(
			report(ALL_PASS),
			report({ a: ["pass", "fail"], b: ["pass", "pass"] }),
		);
		expect(result.regressions).toEqual(["a"]);
		expect(result.pass_all_delta).toBeCloseTo(-0.5, 10);
		expect(result.verdict).toBe("keep");
	});

	test("a scenario that already failed in the baseline is no regression; the arm fixing it is fine", async () => {
		const { compareArms } = await load();
		const baseline = report({ a: ["fail", "pass"], b: ["pass", "pass"] });
		expect(
			compareArms(
				baseline,
				report({ a: ["fail", "fail"], b: ["pass", "pass"] }),
			),
		).toMatchObject({
			regressions: [],
			pass_all_delta: 0,
			verdict: "candidate to remove",
		});
		expect(compareArms(baseline, report(ALL_PASS))).toMatchObject({
			regressions: [],
			verdict: "candidate to remove",
		});
		expect(compareArms(baseline, report(ALL_PASS)).pass_all_delta).toBeCloseTo(
			0.5,
			10,
		);
	});

	test("regressions are listed in scenario-name order", async () => {
		const { compareArms } = await load();
		const result = compareArms(
			report({ z: ["pass"], m: ["pass"], a: ["pass"], k: ["pass"] }),
			report({ z: ["fail"], m: ["pass"], a: ["fail"], k: ["fail"] }),
		);
		expect(result.regressions).toEqual(["a", "k", "z"]);
	});

	test("a not-measured run in either arm: not measured, never a removal on missing data", async () => {
		const { compareArms } = await load();
		const gap = { a: ["pass", "not_measured"], b: ["pass", "pass"] } as Record<
			string,
			Outcome[]
		>;
		expect(compareArms(report(ALL_PASS), report(gap)).verdict).toBe(
			"not measured",
		);
		expect(compareArms(report(gap), report(ALL_PASS)).verdict).toBe(
			"not measured",
		);
		// With a regression too, it is still never a removal.
		expect(
			compareArms(
				report(gap),
				report({ a: ["pass", "pass"], b: ["pass", "fail"] }),
			).verdict,
		).not.toBe("candidate to remove");
	});

	test("stand-in reports (no model ran) are not measured, even when every run passed", async () => {
		const { compareArms } = await load();
		expect(
			compareArms(
				report(ALL_PASS, { mode: "stand-in" }),
				report(ALL_PASS, { mode: "stand-in" }),
			).verdict,
		).toBe("not measured");
		expect(
			compareArms(report(ALL_PASS), report(ALL_PASS, { mode: "stand-in" }))
				.verdict,
		).toBe("not measured");
	});

	test("the cost delta is in integer US cents from the reports' priced totals; null when a report has none", async () => {
		const { compareArms } = await load();
		const result = compareArms(
			report(ALL_PASS, { usd: 1.234 }),
			report(ALL_PASS, { usd: 0.9 }),
		);
		expect(result.cost_delta_minor).toBe(-33);
		expect(Number.isInteger(result.cost_delta_minor)).toBe(true);
		expect(
			compareArms(report(ALL_PASS, { usd: 0.5 }), report(ALL_PASS, { usd: 2 }))
				.cost_delta_minor,
		).toBe(150);
		expect(
			compareArms(report(ALL_PASS), report(ALL_PASS, { usd: 2 }))
				.cost_delta_minor,
		).toBeNull();
	});

	test("arms over different scenarios or repeats cannot be compared", async () => {
		const { compareArms } = await load();
		expect(() =>
			compareArms(report(ALL_PASS), report({ a: ["pass", "pass"] })),
		).toThrow();
		expect(() =>
			compareArms(
				report(ALL_PASS),
				report({ a: ["pass", "pass"], c: ["pass", "pass"] }),
			),
		).toThrow();
		expect(() =>
			compareArms(
				report(ALL_PASS),
				report({ a: ["pass", "pass", "pass"], b: ["pass", "pass", "pass"] }),
			),
		).toThrow();
	});
});

// --- 4. the keyless dry run ---------------------------------------------------------------

const demo = loadDemoBusiness(root("evals/demo_business"));
const rubric = loadRubric(root("evals/rubric.yaml"));
const callback = loadScenario(
	root("evals/scenarios/callback_request_rushed.yaml"),
);

function baseOptions(over: Partial<HarnessOptions> = {}): HarnessOptions {
	return {
		mode: "stand-in",
		scenarios: [callback],
		demo,
		rubric,
		repeats: 1,
		base_seed: 1,
		thresholds: { min_pass_rate: 1 },
		caller: (s, seed) => new ScriptedCaller(s.caller_stand_in, seed),
		judge: () => new ScriptedJudge(),
		now: () => new Date("2030-01-01T00:00:00Z"),
		...over,
	};
}

describe("4. the keyless dry run", () => {
	test("stand-ins only: every arm runs, and every comparison is 'not measured' (no model ran)", async () => {
		const { runAblation, SCAFFOLDS } = await load();
		const ids = SCAFFOLDS.map((s: { id: string }) => s.id);
		const result = await runAblation({
			scaffolds: ids,
			scenarios: [callback],
			repeats: 1,
			base: baseOptions(),
		});
		expect(result.arms.map((a: { id: string }) => a.id)).toEqual([
			"baseline",
			...ids,
		]);
		for (const arm of result.arms as { report: EvalReport }[]) {
			expect(arm.report.mode).toBe("stand-in");
			expect(arm.report.scenarios.map((s) => s.name)).toEqual([callback.name]);
			expect(arm.report.overall.runs).toBe(1);
		}
		expect(
			result.comparisons.map((c: { scaffold: string }) => c.scaffold),
		).toEqual(ids);
		for (const c of result.comparisons as { verdict: string }[])
			expect(c.verdict).toBe("not measured");
	});

	test("a switch that changes nothing (fill-in lines already off in the demo) is never a removal", async () => {
		const { runAblation } = await load();
		expect(demo.config.voice.acknowledgements).toEqual([]);
		// Labelled live with the scenario's scripted receptionist, so runs are measured.
		const result = await runAblation({
			scaffolds: ["fill_in_lines"],
			scenarios: [callback],
			repeats: 1,
			base: baseOptions({
				mode: "live",
				receptionist: () => buildFixtureModel(callback.receptionist_stand_in),
			}),
		});
		const [c] = result.comparisons as { scaffold: string; verdict: string }[];
		expect(c?.scaffold).toBe("fill_in_lines");
		expect(c?.verdict).toBe("not measured");
	});
});

// --- 5. the switch lives in the eval run's options ---------------------------------------

describe("5. a scaffold is turned off only in the eval run's options", () => {
	const withLines = {
		...demo,
		raw: {
			...demo.raw,
			voice: { acknowledgements: ["One moment."], acknowledgement_delay_ms: 0 },
		},
		config: parseBusinessConfig({
			...demo.raw,
			voice: { acknowledgements: ["One moment."], acknowledgement_delay_ms: 0 },
		}),
	};

	test("fill_in_lines off: the arm's own demo business says none, in raw (what the run reads) and config", async () => {
		const { armOptions } = await load();
		const base = baseOptions({ demo: withLines });
		const before = JSON.stringify(base.demo);
		const arm: HarnessOptions = armOptions(base, "fill_in_lines");
		expect(parseBusinessConfig(arm.demo.raw).voice.acknowledgements).toEqual(
			[],
		);
		expect(arm.demo.config.voice.acknowledgements).toEqual([]);
		// The base options are untouched.
		expect(JSON.stringify(base.demo)).toBe(before);
		expect(base.demo.config.voice.acknowledgements).toEqual(["One moment."]);
		// Nothing else about the run changed.
		expect(arm.scenarios).toBe(base.scenarios);
		expect(arm.repeats).toBe(base.repeats);
		expect(arm.reply_judge).toBe(base.reply_judge);
	});

	test("reply_judge off: the arm's own reply_judge option is replaced; the business is not touched", async () => {
		const { armOptions } = await load();
		const base = baseOptions();
		const arm: HarnessOptions = armOptions(base, "reply_judge");
		expect(arm.reply_judge).toBeDefined();
		expect(arm.reply_judge).not.toBe(base.reply_judge);
		expect(arm.demo).toBe(base.demo);
	});

	test("the baseline arm is the base options as given", async () => {
		const { armOptions } = await load();
		const base = baseOptions({ demo: withLines });
		const arm: HarnessOptions = armOptions(base, "baseline");
		expect(arm.demo).toBe(base.demo);
		expect(arm.reply_judge).toBe(base.reply_judge);
	});

	test("no arm touches the environment or a business file on disk", async () => {
		const { armOptions, runAblation, SCAFFOLDS } = await load();
		const files = [
			root("evals/demo_business/business.yaml"),
			root("config/business/README.md"),
		].filter((p) => {
			try {
				readFileSync(p);
				return true;
			} catch {
				return false;
			}
		});
		const disk = () => files.map((p) => readFileSync(p, "utf8"));
		const env = JSON.stringify(process.env);
		const before = disk();
		const ids = SCAFFOLDS.map((s: { id: string }) => s.id);
		for (const id of ["baseline", ...ids])
			armOptions(baseOptions({ demo: withLines }), id);
		await runAblation({
			scaffolds: ids,
			scenarios: [callback],
			repeats: 1,
			base: baseOptions({ demo: withLines }),
		});
		expect(JSON.stringify(process.env)).toBe(env);
		expect(disk()).toEqual(before);
	});

	test("the module reads no environment and loads no business file itself", async () => {
		await load();
		const source = readFileSync(root("src/evals/ablation.ts"), "utf8");
		expect(source).not.toMatch(/process\.env/);
		expect(source).not.toMatch(
			/config\/business|loadBusiness|readBusinessFile/,
		);
		expect(source).not.toMatch(/writeFile|appendFile/);
	});

	test("an unknown arm id is refused", async () => {
		const { armOptions } = await load();
		expect(() => armOptions(baseOptions(), "lookahead")).toThrow();
	});
});
