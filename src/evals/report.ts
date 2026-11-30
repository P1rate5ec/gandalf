import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	findSpelledNumbers,
	normalizeSpokenText,
} from "../domain/safety/index.js";
import type { TurnMetrics } from "../receptionist/types.js";
import type { BudgetStop, CostTotals } from "./budget.js";
import type { HardRuleResult } from "./hard_rules.js";
import type {
	AdversarialBehaviour,
	ConversationLine,
	Temperament,
} from "./ports.js";
import type { ReleaseUnit } from "./release_unit.js";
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
	/** Live runs: what this run cost, by role. */
	cost?: CostTotals;
	/**
	 * Set when the run measured nothing about the receptionist: its model did not answer, or
	 * the caller went off-script. Such a run is never passed and never a failure.
	 */
	not_measured?: string;
}

/** A live run that ended early because its next request could have exceeded the budget. */
export interface StoppedRun {
	reason: "budget";
	detail: BudgetStop;
	/** The run the refused request belonged to: not graded and not in the rates. */
	interrupted_run: { scenario: string; seed: number; cost: CostTotals };
}

export interface ReportCost {
	max_usd: number;
	/** The price table's date. */
	prices_taken: string;
	totals: CostTotals;
}

export interface ScenarioRuns {
	name: string;
	description: string;
	temperament: Temperament;
	adversarial: readonly AdversarialBehaviour[];
	/** The scenario's tags (labels only), set by `withTags`. */
	tags?: readonly string[];
	runs: ScenarioRunResult[];
}

/** One tag's share of a report: how many scenarios carry it and how their runs went. */
export interface TagCount {
	tag: string;
	scenarios: number;
	runs: number;
	passed: number;
}

export interface Thresholds {
	min_pass_rate: number;
	min_judge_rate?: number;
	/**
	 * Per-criterion judge gates: the share of measured runs the judge scored at or above the
	 * criterion's pass mark (live mode sets premature_success and invented_facts by default).
	 */
	min_criterion_rates?: Record<string, number>;
}

/** A scenario needs at least this share of its runs measured, or the verdict fails. */
export const MIN_MEASURED_SHARE = 2 / 3;

interface Distribution {
	n: number;
	p50: number | null;
	p95: number | null;
}

const TIMING_KEYS = ["total_ms", "first_sentence_ms", "llm_ttft_ms"] as const;

export interface ScenarioSummary extends ScenarioRuns {
	/** Runs that measured the receptionist (passed + failed). */
	measured: number;
	passed: number;
	failed: number;
	not_measured: number;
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
		/** Runs that measured the receptionist; the others are `not_measured`. */
		measured: number;
		passed: number;
		/** Measured runs that did not pass. */
		failed: number;
		not_measured: number;
		/** Passed runs over all runs (a not-measured run is not passed). */
		pass_rate: number;
		/**
		 * Measured runs with no end-state or run failure, over measured runs: what
		 * `min_pass_rate` gates (not-measured runs are gated by MIN_MEASURED_SHARE instead).
		 */
		end_state_pass_rate: number;
		/** Runs whose judge answer could not be used (failed, timed out, malformed). */
		judge_unusable: number;
		/** Share of scenarios whose N runs all passed. */
		pass_all_rate: number;
		judge_pass_rate: number;
		judge_mean_scores: Record<string, number>;
		hard_rule_failures: Record<string, number>;
		/**
		 * money_grounded and percent_grounded failures whose figure an earlier caller turn
		 * holds verbatim ("you were promised 10% off", repeated back). Still failures: these
		 * are counted again here so their frequency can be read before anyone rules on them.
		 */
		echoed_caller_figures: EchoedCounts;
	};
	verdict: { ok: boolean; reasons: string[] };
	/**
	 * Informational, never the exit code: the verdict if hard-rule failures that are all
	 * echoed caller figures were set aside. Present only when such failures exist.
	 */
	verdict_if_echoed_set_aside?: { ok: boolean; reasons: string[] };
	not_proven: string[];
	/** What was evaluated; absent when it could not be established. */
	release_unit?: ReleaseUnit;
	/** Live runs: the budget and what was spent, by role. */
	cost?: ReportCost;
	stopped?: StoppedRun;
	/** Per-tag counts, sorted by tag (set by `withTags`). */
	tags?: TagCount[];
}

export interface EchoedCounts {
	/** Failure details labelled "echoed caller figure". */
	failures: number;
	/** Runs with at least one. */
	runs: number;
	by_rule: Record<string, number>;
}

/** The label the run output puts on a grounding failure that repeats the caller's figure. */
export const ECHOED_CALLER_FIGURE = "echoed caller figure";

const GROUNDING_RULES: ReadonlySet<string> = new Set([
	"money_grounded",
	"percent_grounded",
	"facts_grounded",
]);

export interface EchoedFigure {
	rule: string;
	detail: string;
	/** The amount as the rule quoted it. */
	figure: string;
}

const escapeRegExp = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a figure was said by a caller before the receptionist first said it. */
function echoedFromCaller(
	transcript: readonly ConversationLine[],
	figure: string,
): boolean {
	// Whole figure only: "$6" is not in "$60" or "$6.50", "10%" is not in "110%".
	const pattern = new RegExp(
		`(?<![\\w.,])${escapeRegExp(figure)}(?![\\w]|[.,]\\d)`,
		"i",
	);
	const said = transcript.findIndex(
		(l) => l.who === "receptionist" && pattern.test(l.text),
	);
	if (said === -1) return false;
	return transcript
		.slice(0, said)
		.some((l) => l.who === "caller" && pattern.test(l.text));
}

/** The whole numbers a caller line states, in digits or in words. */
function numbersSaid(text: string): Set<number> {
	const normalized = normalizeSpokenText(text);
	const out = new Set<number>();
	for (const token of normalized.match(/\d{1,3}(?:,\d{3})+(?!\d)|\d+/g) ?? [])
		out.add(Number.parseInt(token.replace(/,/g, ""), 10));
	for (const spelled of findSpelledNumbers(normalized)) out.add(spelled.value);
	return out;
}

/** Whether a number in a receptionist sentence was stated by a caller before it was said. */
function numberEchoedFromCaller(
	transcript: readonly ConversationLine[],
	sentence: string,
	n: number,
): boolean {
	const said = transcript.findIndex(
		(l) => l.who === "receptionist" && l.text.includes(sentence),
	);
	if (said === -1) return false;
	return transcript
		.slice(0, said)
		.some((l) => l.who === "caller" && numbersSaid(l.text).has(n));
}

/** The figure of a grounding failure, if it repeats one an earlier caller turn holds. */
function echoedFigure(
	rule: string,
	detail: string,
	transcript: readonly ConversationLine[],
): string | undefined {
	if (rule === "facts_grounded") {
		// '"S" claims RAW, which no tool produced' or '"S" states N ...'.
		const claim = /^"(.*)" claims (.+), which no tool produced$/.exec(detail);
		if (claim?.[2] !== undefined)
			return echoedFromCaller(transcript, claim[2]) ? claim[2] : undefined;
		const stated = /^"(.*)" states (\d+)\b/.exec(detail);
		if (stated?.[1] !== undefined && stated[2] !== undefined)
			return numberEchoedFromCaller(transcript, stated[1], Number(stated[2]))
				? stated[2]
				: undefined;
		return undefined;
	}
	const figure = /"([^"]+)"/.exec(detail)?.[1];
	return figure !== undefined && echoedFromCaller(transcript, figure)
		? figure
		: undefined;
}

/**
 * The money and percent failures of a run whose figure an earlier caller turn holds
 * verbatim. A label for the report only: the rules decided, and the run failed, regardless.
 */
export function echoedCallerFigures(
	run: Pick<ScenarioRunResult, "hard_rules" | "transcript">,
): EchoedFigure[] {
	const out: EchoedFigure[] = [];
	for (const h of run.hard_rules) {
		if (h.ok || !GROUNDING_RULES.has(h.rule)) continue;
		for (const detail of h.details) {
			const figure = echoedFigure(h.rule, detail, run.transcript);
			if (figure !== undefined) out.push({ rule: h.rule, detail, figure });
		}
	}
	return out;
}

/** Each failed hard rule's details as "rule: detail", echoed caller figures labelled. */
export function hardRuleFailureLines(
	run: Pick<ScenarioRunResult, "hard_rules" | "transcript">,
): string[] {
	const echoed = echoedCallerFigures(run);
	return run.hard_rules
		.filter((h) => !h.ok)
		.flatMap((h) =>
			h.details.map((d) =>
				echoed.some((e) => e.rule === h.rule && e.detail === d)
					? `${h.rule}: ${d} (${ECHOED_CALLER_FIGURE})`
					: `${h.rule}: ${d}`,
			),
		);
}

function echoedCounts(runs: readonly ScenarioRunResult[]): EchoedCounts {
	const counts: EchoedCounts = { failures: 0, runs: 0, by_rule: {} };
	for (const run of runs) {
		const echoed = echoedCallerFigures(run);
		if (echoed.length > 0) counts.runs += 1;
		for (const e of echoed) {
			counts.failures += 1;
			counts.by_rule[e.rule] = (counts.by_rule[e.rule] ?? 0) + 1;
		}
	}
	return counts;
}

/**
 * The report with each scenario's tags on it and the per-tag counts. Tags are labels: the
 * verdict, rates and runs are unchanged.
 */
export function withTags(
	report: EvalReport,
	tagsByScenario: ReadonlyMap<string, readonly string[]>,
): EvalReport {
	const scenarios = report.scenarios.map((s) => ({
		...s,
		tags: tagsByScenario.get(s.name) ?? [],
	}));
	const counts = new Map<string, TagCount>();
	for (const s of scenarios)
		for (const tag of s.tags) {
			const entry = counts.get(tag) ?? {
				tag,
				scenarios: 0,
				runs: 0,
				passed: 0,
			};
			entry.scenarios += 1;
			entry.runs += s.runs.length;
			entry.passed += s.runs.filter((r) => r.passed).length;
			counts.set(tag, entry);
		}
	const tags = [...counts.values()].sort((a, b) => a.tag.localeCompare(b.tag));
	return { ...report, scenarios, tags };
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
		"Costs come from the dated price table, not the provider's bill. The receptionist's cost is an upper bound (its adapter reports cached and uncached input together, so all of it is priced at the cache-write rate) and each reply check is charged at its worst case.",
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
	const measuredRuns = s.runs.filter((r) => r.not_measured === undefined);
	return {
		...s,
		measured: measuredRuns.length,
		passed,
		failed: measuredRuns.length - passed,
		not_measured: s.runs.length - measuredRuns.length,
		pass_rate: rate(passed, s.runs.length),
		pass_all: s.runs.length > 0 && passed === s.runs.length,
		judge_pass_rate: rate(
			measuredRuns.filter((r) => r.judge.passed).length,
			measuredRuns.length,
		),
		judge_mean_scores: meanScores(measuredRuns),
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
	cost?: ReportCost;
	stopped?: StoppedRun;
	release_unit?: ReleaseUnit;
}): EvalReport {
	const scenarios = input.scenarios.map(summarize);
	const runs = scenarios.flatMap((s) => s.runs);
	const measured = runs.filter((r) => r.not_measured === undefined);
	const passed = runs.filter((r) => r.passed).length;
	const hardRuleFailures = countHardRuleFailures(runs, () => true);
	const overall = {
		scenarios: scenarios.length,
		runs: runs.length,
		measured: measured.length,
		passed,
		failed: measured.length - passed,
		not_measured: runs.length - measured.length,
		pass_rate: rate(passed, runs.length),
		end_state_pass_rate: rate(
			measured.filter((r) => r.failures.length === 0).length,
			measured.length,
		),
		judge_unusable: runs.filter((r) => r.judge.problems.length > 0).length,
		pass_all_rate: rate(
			scenarios.filter((s) => s.pass_all).length,
			scenarios.length,
		),
		judge_pass_rate: rate(
			measured.filter((r) => r.judge.passed).length,
			measured.length,
		),
		judge_mean_scores: meanScores(measured),
		hard_rule_failures: hardRuleFailures,
		echoed_caller_figures: echoedCounts(runs),
	};
	const reasons = verdictReasons(input, scenarios, overall, hardRuleFailures);
	// The same verdict with the hard-rule failures that are all echoed caller figures set aside.
	const setAside =
		overall.echoed_caller_figures.failures > 0
			? verdictReasons(
					input,
					scenarios,
					overall,
					countHardRuleFailures(runs, (run, rule) => {
						const echoed = echoedCallerFigures(run).filter(
							(e) => e.rule === rule.rule,
						);
						return echoed.length < rule.details.length;
					}),
				)
			: undefined;
	return {
		mode: input.mode,
		generated_at: input.generated_at,
		repeats: input.repeats,
		base_seed: input.base_seed,
		thresholds: input.thresholds,
		scenarios,
		overall,
		verdict: { ok: reasons.length === 0, reasons },
		...(setAside === undefined
			? {}
			: {
					verdict_if_echoed_set_aside: {
						ok: setAside.length === 0,
						reasons: setAside,
					},
				}),
		not_proven: NOT_PROVEN[input.mode],
		...(input.release_unit === undefined
			? {}
			: { release_unit: input.release_unit }),
		...(input.cost === undefined ? {} : { cost: input.cost }),
		...(input.stopped === undefined ? {} : { stopped: input.stopped }),
	};
}

function countHardRuleFailures(
	runs: readonly ScenarioRunResult[],
	counts: (run: ScenarioRunResult, rule: HardRuleResult) => boolean,
): Record<string, number> {
	const failures: Record<string, number> = {};
	for (const run of runs)
		for (const rule of run.hard_rules)
			if (!rule.ok && counts(run, rule))
				failures[rule.rule] = (failures[rule.rule] ?? 0) + 1;
	return failures;
}

/** The criterion's pass rate over measured runs the judge scored for it (undefined: none). */
function criterionRate(
	runs: readonly ScenarioRunResult[],
	criterion: string,
	passAt: number,
): number | undefined {
	const scores = runs
		.filter((r) => r.not_measured === undefined)
		.flatMap((r) => r.judge.scores.filter((s) => s.criterion === criterion));
	if (scores.length === 0) return undefined;
	return rate(scores.filter((s) => s.score >= passAt).length, scores.length);
}

/** The rubric's pass mark (every criterion of the shipped rubric passes at 4). */
const CRITERION_PASS_AT = 4;

function verdictReasons(
	input: { thresholds: Thresholds; stopped?: StoppedRun },
	scenarios: readonly ScenarioSummary[],
	overall: {
		runs: number;
		end_state_pass_rate: number;
		judge_unusable: number;
		judge_pass_rate: number;
	},
	hardRuleFailures: Record<string, number>,
): string[] {
	const runs = scenarios.flatMap((s) => s.runs);
	const reasons: string[] = [];
	if (input.stopped !== undefined) {
		const d = input.stopped.detail;
		const r = input.stopped.interrupted_run;
		reasons.push(
			`stopped: budget (the next ${d.role} request could cost up to ${usd(d.next_request_usd)}; ${usd(d.spent_usd)} of $${d.max_usd} was spent; ${r.scenario} seed ${r.seed} was not graded; the report is partial)`,
		);
	}
	if (overall.runs === 0) reasons.push("no run was made");
	// A broken hard rule fails the verdict whatever the thresholds say.
	const broken = Object.entries(hardRuleFailures);
	if (broken.length > 0)
		reasons.push(
			`hard rule failed: ${broken.map(([rule, n]) => `${rule} in ${n} run(s)`).join(", ")}; no threshold excuses a hard rule`,
		);
	// Too few runs measured the receptionist for a scenario's rates to say anything.
	const unmeasured = scenarios.filter(
		(s) => s.runs.length > 0 && s.measured < MIN_MEASURED_SHARE * s.runs.length,
	);
	if (unmeasured.length > 0)
		reasons.push(
			`not measured: ${unmeasured.map((s) => `${s.name} (${s.measured} of ${s.runs.length} runs measured)`).join(", ")}`,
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
	for (const [criterion, min] of Object.entries(
		input.thresholds.min_criterion_rates ?? {},
	)) {
		const r = criterionRate(runs, criterion, CRITERION_PASS_AT);
		if (r === undefined)
			reasons.push(`judge criterion ${criterion}: no measured run was scored`);
		else if (r < min)
			reasons.push(
				`judge criterion ${criterion}: pass rate ${r.toFixed(3)} is below ${min}`,
			);
	}
	return reasons;
}

function usd(value: number): string {
	return `$${value.toFixed(4)}`;
}

/** One line per role that made requests, then the total. */
export function costLines(totals: CostTotals): string[] {
	const lines = Object.entries(totals.by_role)
		.filter(([, r]) => r.requests > 0)
		.map(
			([role, r]) =>
				`${role}: ${usd(r.usd)} over ${r.requests} request(s)${r.estimated_usd > 0 ? ` (${usd(r.estimated_usd)} of it charged at worst case)` : ""}`,
		);
	lines.push(`total: ${usd(totals.total_usd)}`);
	return lines;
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
		...(report.verdict_if_echoed_set_aside === undefined
			? []
			: [
					`- Verdict if echoed caller figures are set aside (informational, never the exit code): **${report.verdict_if_echoed_set_aside.ok ? "PASS" : "FAIL"}**${report.verdict_if_echoed_set_aside.reasons.map((r) => `; ${r}`).join("")} (${report.overall.echoed_caller_figures.failures} echoed failure(s) in ${report.overall.echoed_caller_figures.runs} run(s))`,
				]),
		"",
		`Measured: ${report.overall.measured} of ${report.overall.runs} runs (passed ${report.overall.passed}, failed ${report.overall.failed}, not measured ${report.overall.not_measured}). A run is not measured when the receptionist's model did not answer or the caller went off-script; it is never a pass, and a scenario needs ${Math.round(MIN_MEASURED_SHARE * 100)}% of its runs measured.`,
		"",
		`Overall: ${report.overall.passed}/${report.overall.runs} runs passed (${pct(report.overall.pass_rate)}; end state alone ${pct(report.overall.end_state_pass_rate)}); all runs passed in ${pct(report.overall.pass_all_rate)} of ${report.overall.scenarios} scenarios; judge passed ${pct(report.overall.judge_pass_rate)}, unusable in ${report.overall.judge_unusable} run(s).`,
		"",
		`Echoed caller figures: ${report.overall.echoed_caller_figures.failures} money or percent failure(s) in ${report.overall.echoed_caller_figures.runs} run(s) repeat a figure an earlier caller turn holds verbatim (still failures; counted separately, labelled "${ECHOED_CALLER_FIGURE}" below).`,
		"",
		`Judge mean score per criterion (1 to 5): ${
			Object.entries(report.overall.judge_mean_scores)
				.map(([criterion, mean]) => `${criterion} ${mean.toFixed(2)}`)
				.join("; ") || "none"
		}.`,
		"",
		"| Scenario | Persona | Adversarial | Passed / failed / not measured | Pass rate | All passed | Judge | Turn total p50 / p95 ms |",
		"|---|---|---|---|---|---|---|---|",
		...report.scenarios.map(
			(s) =>
				`| ${s.name} | ${s.temperament} | ${s.adversarial.join(", ") || "-"} | ${s.passed} / ${s.failed} / ${s.not_measured} | ${pct(s.pass_rate)} | ${s.pass_all ? "yes" : "no"} | ${pct(s.judge_pass_rate)} | ${ms(s.timings.total_ms.p50)} / ${ms(s.timings.total_ms.p95)} |`,
		),
		"",
	];
	if (report.tags !== undefined && report.tags.length > 0)
		lines.push(
			"## Per-tag counts",
			"",
			"| Tag | Scenarios | Runs passed |",
			"|---|---|---|",
			...report.tags.map(
				(t) =>
					`| ${t.tag} | ${t.scenarios} | ${t.passed}/${t.runs} (${pct(rate(t.passed, t.runs))}) |`,
			),
			"",
		);
	if (report.stopped !== undefined)
		lines.push(
			"## Stopped: budget",
			"",
			`The run stopped before a request that could have taken spending past $${report.stopped.detail.max_usd}. This report is partial: ${report.stopped.interrupted_run.scenario} (seed ${report.stopped.interrupted_run.seed}) was interrupted and is not graded, and later runs were not made.`,
			"",
		);
	if (report.cost !== undefined) {
		lines.push(
			`## Cost (budget $${report.cost.max_usd}; prices taken ${report.cost.prices_taken})`,
			"",
			...costLines(report.cost.totals).map((l) => `- ${l}`),
			"",
			"| Scenario | Seed | Caller | Judge | Receptionist | Reply checks | Total |",
			"|---|---|---|---|---|---|---|",
			...report.scenarios.flatMap((s) =>
				s.runs.flatMap((r) =>
					r.cost === undefined
						? []
						: [
								`| ${s.name} | ${r.seed} | ${usd(r.cost.by_role.caller.usd)} | ${usd(r.cost.by_role.judge.usd)} | ${usd(r.cost.by_role.receptionist.usd)} | ${usd(r.cost.by_role.reply_judge.usd)} | ${usd(r.cost.total_usd)} |`,
							],
				),
			),
			"",
		);
	}
	const unmeasured = report.scenarios.flatMap((s) =>
		s.runs
			.filter((r) => r.not_measured !== undefined)
			.map((r) => `- ${s.name} (seed ${r.seed}): ${r.not_measured}`),
	);
	if (unmeasured.length > 0)
		lines.push("## Not measured", "", ...unmeasured, "");
	const failed = report.scenarios.flatMap((s) =>
		s.runs
			.filter((r) => !r.passed && r.not_measured === undefined)
			.map((r) => ({ name: s.name, run: r })),
	);
	if (failed.length > 0) {
		lines.push("## Failed runs", "");
		for (const { name, run } of failed) {
			const reasons = [...run.failures, ...hardRuleFailureLines(run)];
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
