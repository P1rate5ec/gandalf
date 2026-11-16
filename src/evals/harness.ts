import type { LlmClient } from "../adapters/llm/port.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import type { DemoBusiness } from "./demo_business.js";
import type { CallerModel, JudgeModel, Rubric } from "./ports.js";
import {
	buildReport,
	type EvalReport,
	type ScenarioRunResult,
	type ScenarioRuns,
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
	now: () => Date;
	onRun?: (scenario: Scenario, result: ScenarioRunResult) => void;
}

/** Every scenario, N times each, then the report with rates and the verdict. */
export async function runHarness(options: HarnessOptions): Promise<EvalReport> {
	const results: ScenarioRuns[] = [];
	for (const scenario of options.scenarios) {
		const runs: ScenarioRunResult[] = [];
		for (let i = 0; i < options.repeats; i++) {
			const seed = options.base_seed + i;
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
			});
			runs.push(result);
			options.onRun?.(scenario, result);
		}
		results.push({
			name: scenario.name,
			description: scenario.description,
			temperament: scenario.persona.temperament,
			adversarial: scenario.adversarial,
			runs,
		});
	}
	return buildReport({
		mode: options.mode,
		generated_at: options.now().toISOString(),
		repeats: options.repeats,
		base_seed: options.base_seed,
		thresholds: options.thresholds,
		scenarios: results,
	});
}
