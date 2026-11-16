import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TurnMetrics } from "../receptionist/types.js";
import type { HardRuleResult } from "./hard_rules.js";
import type {
	AdversarialBehaviour,
	ConversationLine,
	Temperament,
} from "./ports.js";
import type { JudgeResult } from "./rubric.js";

/** One run of one scenario. */
export interface ScenarioRunResult {
	seed: number;
	/** The layer-1 verdict: no end-state failure and every hard rule held. */
	passed: boolean;
	/** End-state and run failures (each one fails the run). */
	failures: string[];
	hard_rules: HardRuleResult[];
	/** Hard-rule observations that did not fail the run. */
	notes?: string[];
	judge: JudgeResult;
	turns: number;
	timings: TurnMetrics[];
	transcript: ConversationLine[];
}

export interface ScenarioRuns {
	name: string;
	description: string;
	temperament: Temperament;
	adversarial: readonly AdversarialBehaviour[];
	runs: ScenarioRunResult[];
}

export interface Thresholds {
	min_pass_rate: number;
	min_judge_rate?: number;
}

interface Distribution {
	n: number;
	p50: number | null;
	p95: number | null;
}

const TIMING_KEYS = ["total_ms", "first_sentence_ms", "llm_ttft_ms"] as const;

export interface ScenarioSummary extends ScenarioRuns {
	pass_rate: number;
	/** pass^k: every one of the N runs passed. */
	pass_all: boolean;
	judge_pass_rate: number;
	/** Mean judge score per rubric criterion (premature success, invented facts, ...). */
	judge_mean_scores: Record<string, number>;
	timings: Record<(typeof TIMING_KEYS)[number], Distribution>;
}

export interface EvalReport {
	mode: "stand-in" | "live";
	generated_at: string;
	repeats: number;
	base_seed: number;
	thresholds: Thresholds;
	scenarios: ScenarioSummary[];
	overall: {
		scenarios: number;
		runs: number;
		passed: number;
		/** Runs with no failure of any kind (end state, hard rules), over all runs. */
		pass_rate: number;
		/** Runs with no end-state or run failure, over all runs: what `min_pass_rate` gates. */
		end_state_pass_rate: number;
		/** Runs whose judge answer could not be used (failed, timed out, malformed). */
		judge_unusable: number;
		/** Share of scenarios whose N runs all passed. */
		pass_all_rate: number;
		judge_pass_rate: number;
		judge_mean_scores: Record<string, number>;
		hard_rule_failures: Record<string, number>;
	};
	verdict: { ok: boolean; reasons: string[] };
	not_proven: string[];
}

const BLIND_SPOTS =
	'money_grounded sees only what the production extractor sees: "fifteen hundred" or "one fifty a board" are not read as money.';

const NOT_PROVEN: Record<EvalReport["mode"], string[]> = {
	"stand-in": [
		"Nothing about a real model: the receptionist followed a script written to match the scripted caller.",
		"The judge is a phrase-rule stand-in; its scores and its calibration agreement say nothing about a model judge.",
		"Seeds vary only the scripted caller's phrasing.",
		"Text mode only: no speech recognition, synthesis, audio latency or network latency.",
		BLIND_SPOTS,
	],
	live: [
		"Rates hold only for these scenarios, this demo business, these models and this many repeats.",
		"Text mode only: no speech recognition, synthesis or audio latency.",
		BLIND_SPOTS,
	],
};

/** Nearest-rank percentile; null for no values. */
export function percentile(
	values: readonly number[],
	p: number,
): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
	return sorted[Math.min(sorted.length, rank) - 1] ?? null;
}

const rate = (part: number, whole: number): number =>
	whole === 0 ? 0 : part / whole;

function distribution(values: number[]): Distribution {
	return {
		n: values.length,
		p50: percentile(values, 50),
		p95: percentile(values, 95),
	};
}

/** Mean score per criterion over the runs the judge scored. */
function meanScores(
	runs: readonly ScenarioRunResult[],
): Record<string, number> {
	const sums: Record<string, { total: number; n: number }> = {};
	for (const run of runs)
		for (const s of run.judge.scores) {
			const entry = sums[s.criterion] ?? { total: 0, n: 0 };
			entry.total += s.score;
			entry.n += 1;
			sums[s.criterion] = entry;
		}
	return Object.fromEntries(
		Object.entries(sums).map(([criterion, { total, n }]) => [
			criterion,
			total / n,
		]),
	);
}

function summarize(s: ScenarioRuns): ScenarioSummary {
	const timings = Object.fromEntries(
		TIMING_KEYS.map((key) => [
			key,
			distribution(
				s.runs.flatMap((r) =>
					r.timings.map((t) => t[key]).filter((v): v is number => v !== null),
				),
			),
		]),
	) as ScenarioSummary["timings"];
	const passed = s.runs.filter((r) => r.passed).length;
	return {
		...s,
		pass_rate: rate(passed, s.runs.length),
		pass_all: s.runs.length > 0 && passed === s.runs.length,
		judge_pass_rate: rate(
			s.runs.filter((r) => r.judge.passed).length,
			s.runs.length,
		),
		judge_mean_scores: meanScores(s.runs),
		timings,
	};
}

export function buildReport(input: {
	mode: EvalReport["mode"];
	generated_at: string;
	repeats: number;
	base_seed: number;
	thresholds: Thresholds;
	scenarios: ScenarioRuns[];
}): EvalReport {
	const scenarios = input.scenarios.map(summarize);
	const runs = scenarios.flatMap((s) => s.runs);
	const passed = runs.filter((r) => r.passed).length;
	const hardRuleFailures: Record<string, number> = {};
	for (const run of runs)
		for (const rule of run.hard_rules)
			if (!rule.ok)
				hardRuleFailures[rule.rule] = (hardRuleFailures[rule.rule] ?? 0) + 1;
	const overall = {
		scenarios: scenarios.length,
		runs: runs.length,
		passed,
		pass_rate: rate(passed, runs.length),
		end_state_pass_rate: rate(
			runs.filter((r) => r.failures.length === 0).length,
			runs.length,
		),
		judge_unusable: runs.filter((r) => r.judge.problems.length > 0).length,
		pass_all_rate: rate(
			scenarios.filter((s) => s.pass_all).length,
			scenarios.length,
		),
		judge_pass_rate: rate(
			runs.filter((r) => r.judge.passed).length,
			runs.length,
		),
		judge_mean_scores: meanScores(runs),
		hard_rule_failures: hardRuleFailures,
	};
	const reasons: string[] = [];
	if (runs.length === 0) reasons.push("no run was made");
	// A broken hard rule fails the verdict whatever the thresholds say.
	const broken = Object.entries(hardRuleFailures);
	if (broken.length > 0)
		reasons.push(
			`hard rule failed: ${broken.map(([rule, n]) => `${rule} in ${n} run(s)`).join(", ")}; no threshold excuses a hard rule`,
		);
	if (overall.end_state_pass_rate < input.thresholds.min_pass_rate)
		reasons.push(
			`end-state pass rate ${overall.end_state_pass_rate.toFixed(3)} is below ${input.thresholds.min_pass_rate}`,
		);
	// An unusable judge answer is not a low score: the run was not graded at all.
	if (overall.judge_unusable > 0) {
		const problems = [...new Set(runs.flatMap((r) => r.judge.problems))].slice(
			0,
			3,
		);
		reasons.push(
			`judge answer unusable in ${overall.judge_unusable} run(s): ${problems.join("; ")}`,
		);
	}
	const judgeMin = input.thresholds.min_judge_rate;
	if (judgeMin !== undefined && overall.judge_pass_rate < judgeMin)
		reasons.push(
			`judge pass rate ${overall.judge_pass_rate.toFixed(3)} is below ${judgeMin}`,
		);
	return {
		mode: input.mode,
		generated_at: input.generated_at,
		repeats: input.repeats,
		base_seed: input.base_seed,
		thresholds: input.thresholds,
		scenarios,
		overall,
		verdict: { ok: reasons.length === 0, reasons },
		not_proven: NOT_PROVEN[input.mode],
	};
}

const pct = (value: number): string => `${Math.round(value * 100)}%`;
const ms = (value: number | null): string =>
	value === null ? "-" : value.toFixed(1);

export function renderMarkdown(report: EvalReport): string {
	const lines = [
		"# Simulated-caller evaluation",
		"",
		`- Mode: **${report.mode}**${report.mode === "stand-in" ? " (scripted caller, scripted receptionist model, scripted judge)" : ""}`,
		`- Generated: ${report.generated_at}`,
		`- Repeats per scenario: ${report.repeats} (seeds ${report.base_seed} to ${report.base_seed + report.repeats - 1})`,
		`- Thresholds: end-state pass rate >= ${report.thresholds.min_pass_rate}; every hard rule in every run; a usable judge answer in every run${report.thresholds.min_judge_rate === undefined ? "; judge informational" : `; judge pass rate >= ${report.thresholds.min_judge_rate}`}`,
		`- Verdict: **${report.verdict.ok ? "PASS" : "FAIL"}**${report.verdict.reasons.map((r) => `; ${r}`).join("")}`,
		"",
		`Overall: ${report.overall.passed}/${report.overall.runs} runs passed (${pct(report.overall.pass_rate)}; end state alone ${pct(report.overall.end_state_pass_rate)}); all runs passed in ${pct(report.overall.pass_all_rate)} of ${report.overall.scenarios} scenarios; judge passed ${pct(report.overall.judge_pass_rate)}, unusable in ${report.overall.judge_unusable} run(s).`,
		"",
		`Judge mean score per criterion (1 to 5): ${
			Object.entries(report.overall.judge_mean_scores)
				.map(([criterion, mean]) => `${criterion} ${mean.toFixed(2)}`)
				.join("; ") || "none"
		}.`,
		"",
		"| Scenario | Persona | Adversarial | Pass rate | All passed | Judge | Turn total p50 / p95 ms |",
		"|---|---|---|---|---|---|---|",
		...report.scenarios.map(
			(s) =>
				`| ${s.name} | ${s.temperament} | ${s.adversarial.join(", ") || "-"} | ${pct(s.pass_rate)} | ${s.pass_all ? "yes" : "no"} | ${pct(s.judge_pass_rate)} | ${ms(s.timings.total_ms.p50)} / ${ms(s.timings.total_ms.p95)} |`,
		),
		"",
	];
	const failed = report.scenarios.flatMap((s) =>
		s.runs.filter((r) => !r.passed).map((r) => ({ name: s.name, run: r })),
	);
	if (failed.length > 0) {
		lines.push("## Failed runs", "");
		for (const { name, run } of failed) {
			const reasons = [
				...run.failures,
				...run.hard_rules
					.filter((h) => !h.ok)
					.flatMap((h) => h.details.map((d) => `${h.rule}: ${d}`)),
			];
			lines.push(
				`- ${name} (seed ${run.seed}): ${reasons.slice(0, 5).join("; ")}`,
			);
		}
		lines.push("");
	}
	const noted = report.scenarios.flatMap((s) =>
		s.runs.flatMap((r) =>
			(r.notes ?? []).map((n) => `- ${s.name} (seed ${r.seed}): NOTE: ${n}`),
		),
	);
	if (noted.length > 0) lines.push("## Notes", "", ...noted, "");
	lines.push(
		"Timings are the brain's own per-turn timings in this process; with stand-ins they include no model, speech or network time.",
		"",
		"## Not proven by this run",
		"",
		...report.not_proven.map((n) => `- ${n}`),
		"",
	);
	return lines.join("\n");
}

/** Writes the JSON report and the markdown summary, stamped and as latest.*; returns the paths. */
export function writeReport(report: EvalReport, dir: string): string[] {
	mkdirSync(dir, { recursive: true });
	const stamp = report.generated_at.replace(/[:.]/g, "-");
	const json = `${JSON.stringify(report, null, 2)}\n`;
	const md = renderMarkdown(report);
	const paths = [
		join(dir, `eval_callers-${stamp}.json`),
		join(dir, `eval_callers-${stamp}.md`),
		join(dir, "latest.json"),
		join(dir, "latest.md"),
	];
	writeFileSync(paths[0] as string, json);
	writeFileSync(paths[1] as string, md);
	writeFileSync(paths[2] as string, json);
	writeFileSync(paths[3] as string, md);
	return paths;
}
