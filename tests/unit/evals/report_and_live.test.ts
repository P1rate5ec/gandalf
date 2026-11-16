import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { resolveLiveEvalProviders } from "../../../src/evals/live.js";
import {
	buildReport,
	percentile,
	renderMarkdown,
	type ScenarioRunResult,
} from "../../../src/evals/report.js";

function run(
	seed: number,
	passed: boolean,
	judged = true,
	options: { hard_ok?: boolean; judge_problem?: string } = {},
): ScenarioRunResult {
	const hardOk = options.hard_ok ?? true;
	return {
		seed,
		passed: passed && hardOk,
		failures: passed ? [] : ["records.leads: expected 1 row(s), got 0"],
		hard_rules: [
			{
				rule: "no_card_digits",
				ok: hardOk,
				details: hardOk ? [] : ["stored call_turns holds the card"],
			},
		],
		judge: {
			passed: judged && options.judge_problem === undefined,
			scores: [
				{ criterion: "premature_success", score: judged ? 5 : 1, reason: "r" },
			],
			problems:
				options.judge_problem === undefined ? [] : [options.judge_problem],
		},
		turns: 3,
		timings: [
			{
				llm_ttft_ms: 1,
				first_sentence_ms: 2,
				tool_ms: 0,
				llm_calls: 1,
				total_ms: 3,
			},
		],
		transcript: [],
	};
}

const meta = {
	temperament: "cooperative" as const,
	adversarial: [],
	description: "d",
};

describe("report", () => {
	test("percentile picks the nearest rank", () => {
		expect(percentile([1, 2, 3, 4], 50)).toBe(2);
		expect(percentile([1, 2, 3, 4], 95)).toBe(4);
		expect(percentile([], 50)).toBeNull();
	});

	test("rates, pass^k and the verdict", () => {
		const report = buildReport({
			mode: "stand-in",
			repeats: 3,
			base_seed: 1,
			thresholds: { min_pass_rate: 1 },
			generated_at: "2030-01-01T00:00:00.000Z",
			scenarios: [
				{
					name: "a",
					...meta,
					runs: [run(1, true), run(2, true), run(3, true)],
				},
				{
					name: "b",
					...meta,
					runs: [run(1, true), run(2, false), run(3, true)],
				},
			],
		});
		const [a, b] = report.scenarios;
		expect(a?.pass_rate).toBe(1);
		expect(a?.pass_all).toBe(true);
		expect(b?.pass_rate).toBeCloseTo(2 / 3);
		expect(b?.pass_all).toBe(false);
		expect(report.overall.runs).toBe(6);
		expect(report.overall.pass_rate).toBeCloseTo(5 / 6);
		expect(report.overall.pass_all_rate).toBe(0.5);
		expect(report.verdict.ok).toBe(false);
		expect(report.verdict.reasons).toHaveLength(1);
		expect(report.verdict.reasons[0]).toContain("end-state pass rate");
		expect(a?.timings.total_ms.p50).toBe(3);
		expect(a?.judge_mean_scores.premature_success).toBe(5);
		expect(report.overall.judge_mean_scores.premature_success).toBe(5);
	});

	test("the judge threshold gates only when it is set", () => {
		const scenarios = [
			{ name: "a", ...meta, runs: [run(1, true, false), run(2, true, false)] },
		];
		const base = {
			mode: "stand-in" as const,
			repeats: 2,
			base_seed: 1,
			generated_at: "2030-01-01T00:00:00.000Z",
			scenarios,
		};
		expect(
			buildReport({ ...base, thresholds: { min_pass_rate: 1 } }).verdict.ok,
		).toBe(true);
		expect(
			buildReport({
				...base,
				thresholds: { min_pass_rate: 1, min_judge_rate: 0.5 },
			}).verdict.ok,
		).toBe(false);
	});

	const reportOf = (
		runs: ScenarioRunResult[],
		mode: "stand-in" | "live",
		min_pass_rate: number,
	) =>
		buildReport({
			mode,
			repeats: runs.length,
			base_seed: 1,
			thresholds: { min_pass_rate },
			generated_at: "2030-01-01T00:00:00.000Z",
			scenarios: [{ name: "a", ...meta, runs }],
		});

	test("F5: one hard-rule failure in 42 runs fails the verdict under a 0.95 pass-rate threshold", () => {
		const runs = Array.from({ length: 42 }, (_, i) =>
			run(i + 1, true, true, { hard_ok: i !== 7 }),
		);
		const report = reportOf(runs, "stand-in", 0.95);
		expect(report.verdict.ok).toBe(false);
		expect(report.verdict.reasons.join(" ")).toContain("hard rule");
		expect(report.verdict.reasons.join(" ")).toContain("no_card_digits");
	});

	test("F5: a zero pass-rate threshold does not excuse hard-rule failures", () => {
		const runs = [1, 2, 3].map((seed) =>
			run(seed, false, true, { hard_ok: false }),
		);
		expect(reportOf(runs, "stand-in", 0).verdict.ok).toBe(false);
	});

	test("F5: the pass-rate threshold applies to end-state failures only", () => {
		const runs = [run(1, true), run(2, false), run(3, true), run(4, true)];
		expect(reportOf(runs, "stand-in", 0.7).verdict.ok).toBe(true);
		expect(reportOf(runs, "stand-in", 0.8).verdict.ok).toBe(false);
	});

	test("F6: an unusable judge answer is its own verdict reason, apart from a low score", () => {
		const runs = [
			run(1, true),
			run(2, true, true, {
				judge_problem: "judge failed: Error: provider down",
			}),
		];
		const report = reportOf(runs, "live", 1);
		expect(report.verdict.ok).toBe(false);
		expect(report.verdict.reasons.join(" ")).toContain("unusable");
		expect(report.verdict.reasons.join(" ")).toContain("provider down");
		expect(report.overall.judge_unusable).toBe(1);
	});

	test("the markdown summary names the mode, each scenario and what is not proven", () => {
		const report = buildReport({
			mode: "stand-in",
			repeats: 1,
			base_seed: 1,
			thresholds: { min_pass_rate: 1 },
			generated_at: "2030-01-01T00:00:00.000Z",
			scenarios: [{ name: "alpha_case", ...meta, runs: [run(1, true)] }],
		});
		const md = renderMarkdown(report);
		expect(md).toContain("stand-in");
		expect(md).toContain("alpha_case");
		expect(md).toMatch(/not proven/i);
	});
});

describe("live mode", () => {
	test("F14: src/evals imports nothing from src/cli (the CLI resolves models and passes them in)", () => {
		const dir = fileURLToPath(new URL("../../../src/evals/", import.meta.url));
		for (const file of readdirSync(dir))
			expect(readFileSync(`${dir}${file}`, "utf8"), file).not.toMatch(
				/from "\.\.\/cli\//,
			);
	});

	test("with a receptionist resolved but no caller or judge provider it is still blocked", () => {
		const live = resolveLiveEvalProviders(
			{},
			{
				ok: true,
				client: { stream: () => (async function* () {})() },
				timeout_ms: 8000,
				reply_judge: {
					judge: async () => ({ verdict: "unclear", failed: true }),
				},
				reply_judge_timeout_ms: 1500,
			},
		);
		expect(live.ok).toBe(false);
		if (live.ok) return;
		expect(live.missing.join("\n")).not.toContain("receptionist");
	});

	test("with nothing configured it is blocked and lists every missing provider", () => {
		const live = resolveLiveEvalProviders(
			{},
			{
				ok: false,
				missing: ['LLM_PROVIDER (unset or "scripted")'],
			},
		);
		expect(live.ok).toBe(false);
		if (live.ok) return;
		const text = live.missing.join("\n");
		expect(text).toContain("LLM_PROVIDER");
		expect(text).toMatch(/caller model/i);
		expect(text).toMatch(/judge model/i);
	});
});
