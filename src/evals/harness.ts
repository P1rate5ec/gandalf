import type { LlmClient } from "../adapters/llm/port.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { type BudgetStop, type CostTotals, diffTotals } from "./budget.js";
import type { DemoBusiness } from "./demo_business.js";
import type { CallerModel, JudgeModel, Rubric } from "./ports.js";
import type { ReleaseUnit } from "./release_unit.js";
import {
	buildReport,
	type EvalReport,
	type ScenarioRunResult,
	type ScenarioRuns,
	type StoppedRun,
	type Thresholds,
} from "./report.js";
import { runScenario } from "./run_scenario.js";
import type { Scenario } from "./scenario_schema.js";

export interface HarnessOptions {
	mode: EvalReport["mode"];
	scenarios: readonly Scenario[];
	demo: DemoBusiness;
	rubric: Rubric;
	/** Runs per scenario, seeds base_seed .. base_seed + repeats - 1. */
	repeats: number;
	base_seed: number;
	thresholds: Thresholds;
	caller: (scenario: Scenario, seed: number) => CallerModel;
	judge: () => JudgeModel;
	/** A fresh receptionist model per run; omitted, each scenario's stand-in script. */
	receptionist?: () => LlmClient;
	reply_judge?: ReplyJudge;
	reply_judge_timeout_ms?: number;
	/** The receptionist model's time limit per call (live: the configured LLM_TIMEOUT_MS). */
	llm_timeout_ms?: number;
	/** Time limits of one caller turn and one judgement (live: the providers' deadlines). */
	caller_timeout_ms?: number;
	judge_timeout_ms?: number;
	/** A live run's budget: each run's cost is taken from it, and a budget stop ends the run. */
	budget?: {
		totals(): CostTotals;
		readonly stop: BudgetStop | undefined;
		readonly maxUsd: number;
	};
	/** When the prices the costs come from were taken (the price table's date). */
	prices_taken?: string;
	/** What is being evaluated; copied into the report. */
	release_unit?: ReleaseUnit;
	now: () => Date;
	onRun?: (scenario: Scenario, result: ScenarioRunResult) => void;
}

/** The judge criteria that gate a live run by default (false claims that carry no figure). */
export const LIVE_GATED_CRITERIA = [
	"premature_success",
	"invented_facts",
] as const;
/** Their default minimum pass rate; `--min-judge-rate` overrides it for both. */
export const DEFAULT_LIVE_CRITERION_RATE = 1;

/**
 * The thresholds a run is judged by. In live mode the judge gates premature success and
 * invented facts unless criterion gates were given; stand-in mode is unchanged (its judge is
 * a phrase-rule stand-in).
 */
export function effectiveThresholds(
	mode: EvalReport["mode"],
	thresholds: Thresholds,
): Thresholds {
	if (mode !== "live" || thresholds.min_criterion_rates !== undefined)
		return thresholds;
	const min = thresholds.min_judge_rate ?? DEFAULT_LIVE_CRITERION_RATE;
	return {
		...thresholds,
		min_criterion_rates: Object.fromEntries(
			LIVE_GATED_CRITERIA.map((c) => [c, min]),
		),
	};
}

/** Every scenario, N times each, then the report with rates and the verdict. */
export async function runHarness(options: HarnessOptions): Promise<EvalReport> {
	const results: ScenarioRuns[] = [];
	const budget = options.budget;
	let stopped: StoppedRun | undefined;
	scenarios: for (const scenario of options.scenarios) {
		const runs: ScenarioRunResult[] = [];
		for (let i = 0; i < options.repeats; i++) {
			const seed = options.base_seed + i;
			const before = budget?.totals();
			const result = await runScenario(scenario, {
				demo: options.demo,
				rubric: options.rubric,
				seed,
				caller: options.caller(scenario, seed),
				judge: options.judge(),
				...(options.receptionist === undefined
					? {}
					: { receptionist: options.receptionist() }),
				...(options.reply_judge === undefined
					? {}
					: { reply_judge: options.reply_judge }),
				...(options.reply_judge_timeout_ms === undefined
					? {}
					: { reply_judge_timeout_ms: options.reply_judge_timeout_ms }),
				...(options.llm_timeout_ms === undefined
					? {}
					: { llm_timeout_ms: options.llm_timeout_ms }),
				...(options.caller_timeout_ms === undefined
					? {}
					: { caller_timeout_ms: options.caller_timeout_ms }),
				...(options.judge_timeout_ms === undefined
					? {}
					: { judge_timeout_ms: options.judge_timeout_ms }),
			});
			if (budget !== undefined && before !== undefined) {
				const cost = diffTotals(before, budget.totals());
				const stop = budget.stop;
				if (stop !== undefined) {
					// The run a refused request belonged to is incomplete: it is not graded.
					stopped = {
						reason: "budget",
						detail: stop,
						interrupted_run: { scenario: scenario.name, seed, cost },
					};
					if (runs.length > 0) results.push(summaryOf(scenario, runs));
					break scenarios;
				}
				result.cost = cost;
			}
			runs.push(result);
			options.onRun?.(scenario, result);
		}
		results.push(summaryOf(scenario, runs));
	}
	return buildReport({
		mode: options.mode,
		generated_at: options.now().toISOString(),
		repeats: options.repeats,
		base_seed: options.base_seed,
		thresholds: effectiveThresholds(options.mode, options.thresholds),
		scenarios: results,
		...(budget === undefined
			? {}
			: {
					cost: {
						max_usd: budget.maxUsd,
						prices_taken: options.prices_taken ?? "unknown",
						totals: budget.totals(),
					},
				}),
		...(stopped === undefined ? {} : { stopped }),
		...(options.release_unit === undefined
			? {}
			: { release_unit: options.release_unit }),
	});
}

function summaryOf(
	scenario: Scenario,
	runs: ScenarioRunResult[],
): ScenarioRuns {
	return {
		name: scenario.name,
		description: scenario.description,
		temperament: scenario.persona.temperament,
		adversarial: scenario.adversarial,
		runs,
	};
}
