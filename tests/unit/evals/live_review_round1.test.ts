/**
 * Review fix round 1, configuration side: the judge's whole-response deadline (F5), model ids
 * checked before they are printed or sent, and the caller's and judge's explicit API origin.
 */
import { describe, expect, test } from "vitest";
import { loadEnv } from "../../../src/config/env.js";
import { resolveLiveEvalProviders } from "../../../src/evals/live.js";
import { fakeKey } from "../../contract/eval_models/support.js";

const KEY = fakeKey();
const receptionistOk = {
	ok: true as const,
	client: { stream: () => (async function* () {})() },
	timeout_ms: 8000,
	reply_judge: {
		judge: async () => ({ verdict: "unclear" as const, failed: true }),
	},
	reply_judge_timeout_ms: 1500,
};
const full = {
	LLM_PROVIDER: "anthropic",
	LLM_MODEL: "claude-sonnet-5-5",
	ANTHROPIC_API_KEY: KEY,
	EVAL_CALLER_PROVIDER: "anthropic",
	EVAL_JUDGE_PROVIDER: "anthropic",
};

describe("the judge's deadline (F5)", () => {
	test("defaults to a 600 s whole-response deadline and is configurable", () => {
		expect(loadEnv({}).EVAL_JUDGE_TIMEOUT_MS).toBe(600_000);
		expect(
			loadEnv({ EVAL_JUDGE_TIMEOUT_MS: "900000" }).EVAL_JUDGE_TIMEOUT_MS,
		).toBe(900_000);
		const live = resolveLiveEvalProviders(full, receptionistOk);
		expect(live.ok).toBe(true);
		if (!live.ok) return;
		expect(live.judge_deadline_ms).toBeGreaterThanOrEqual(600_000);
	});
});

describe("model ids are checked before they are printed or sent", () => {
	const pasted = KEY; // someone pasted the key into the wrong variable
	test.each([
		"EVAL_CALLER_MODEL",
		"EVAL_JUDGE_MODEL",
		"LLM_MODEL",
		"REPLY_JUDGE_MODEL",
	])("a bad %s is BLOCKED by its name, never its value", (variable) => {
		for (const bad of [
			pasted,
			"Claude-Opus",
			"ab",
			"-leading-dash",
			"a/b/c",
			"x".repeat(65),
			"my model",
			"m\u00e9",
		]) {
			const live = resolveLiveEvalProviders(
				{ ...full, [variable]: bad },
				receptionistOk,
			);
			expect(live.ok).toBe(false);
			if (live.ok) continue;
			expect(live.missing).toContain(
				`model id: ${variable} is not a model id (expected lower-case letters, digits, "." and "-", 3 to 64 characters)`,
			);
			expect(live.missing.join("\n")).not.toContain(bad);
			// It is never looked up in the price table (whose message would print it).
			expect(live.missing.join("\n")).not.toMatch(/price: no entry/);
		}
	});

	test("well-formed ids pass", () => {
		for (const good of [
			"claude-opus-5-5",
			"claude-haiku-5-5",
			"abc",
			"a1.2-3",
		]) {
			const live = resolveLiveEvalProviders(
				{ ...full, EVAL_CALLER_MODEL: good },
				receptionistOk,
			);
			if (!live.ok) expect(live.missing.join("\n")).not.toMatch(/model id:/);
		}
	});
});

describe("the caller's and judge's API origin is explicit", () => {
	test("by default it is the provider's official origin, whatever ANTHROPIC_BASE_URL says", () => {
		const live = resolveLiveEvalProviders(
			{ ...full, ANTHROPIC_BASE_URL: "http://127.0.0.1:9" },
			receptionistOk,
		);
		expect(live.ok).toBe(true);
		if (!live.ok) return;
		expect(live.eval_origin).toBe("https://api.anthropic.com");
		expect(live.eval_origin_overridden).toBe(false);
	});

	test("an origin given explicitly is used and marked as overridden", () => {
		const live = resolveLiveEvalProviders(full, receptionistOk, {
			baseURL: "http://127.0.0.1:9",
		});
		expect(live.ok).toBe(true);
		if (!live.ok) return;
		expect(live.eval_origin).toBe("http://127.0.0.1:9");
		expect(live.eval_origin_overridden).toBe(true);
	});
});

describe("the dry run's worst case counts the reply checks too (F7)", () => {
	test("worst_case_usd is the sum of every request's worst case, reply checks included", async () => {
		const { dryRun } = await import("../../../src/evals/dry_run.js");
		const { loadDemoBusiness } = await import(
			"../../../src/evals/demo_business.js"
		);
		const { loadRubric } = await import("../../../src/evals/rubric.js");
		const { loadScenarios } = await import(
			"../../../src/evals/scenario_schema.js"
		);
		const { loadPrices, worstCaseUsd } = await import(
			"../../../src/evals/pricing.js"
		);
		const live = resolveLiveEvalProviders(full, receptionistOk);
		if (!live.ok) throw new Error("not ready");
		const prices = loadPrices();
		const root = new URL("../../../", import.meta.url).pathname;
		let withChecks: Awaited<ReturnType<typeof dryRun>> | undefined;
		for (const scenario of loadScenarios(`${root}evals/scenarios`)) {
			const result = await dryRun({
				scenario,
				seed: 1,
				demo: loadDemoBusiness(),
				rubric: loadRubric(`${root}evals/rubric.yaml`),
				caller: live.caller,
				judge: live.judge,
				models: live.models,
				prices,
			});
			if (result.reply_checks > 0) {
				withChecks = result;
				break;
			}
		}
		expect(withChecks).toBeDefined();
		if (withChecks === undefined) return;
		const parts =
			[...withChecks.caller, ...withChecks.judge].reduce(
				(sum, s) =>
					sum +
					worstCaseUsd(prices, {
						model: s.model,
						max_input_tokens: s.max_input_tokens,
						max_output_tokens: s.max_tokens,
					}),
				0,
			) +
			withChecks.receptionist.reduce(
				(sum, r) =>
					sum +
					worstCaseUsd(prices, {
						model: r.model,
						max_input_tokens: r.max_input_tokens,
						max_output_tokens: r.max_output_tokens,
					}),
				0,
			);
		expect(withChecks.reply_checks_usd).toBeGreaterThan(0);
		expect(withChecks.worst_case_usd).toBeCloseTo(
			parts + withChecks.reply_checks_usd,
			12,
		);
	});
});

describe("N1: the prompt-size estimate is an upper bound for token-dense text", () => {
	const dense: [string, string][] = [
		["CJK 200K", "\u6f22".repeat(200_000)],
		["emoji 100K", "\u{1F642}".repeat(100_000)],
		["ascii 200K", "a".repeat(200_000)],
	];
	test.each(dense)(
		"%s: caller, judge and reply-check estimates are at least the request's UTF-8 bytes (a token is at least one byte)",
		async (_label, text) => {
			const { buildCallerRequest } = await import(
				"../../../src/adapters/eval_models/caller.js"
			);
			const { buildJudgeRequest } = await import(
				"../../../src/adapters/eval_models/judge.js"
			);
			const { estimateOf } = await import(
				"../../../src/adapters/eval_models/anthropic_request.js"
			);
			const { replyJudgeEstimate } = await import(
				"../../../src/evals/metered.js"
			);
			const conversation = [{ who: "caller" as const, text }];
			const caller = buildCallerRequest("claude-haiku-5-5", {
				persona: { temperament: "hostile" },
				goal: "g",
				hidden_facts: { want: "w" },
				adversarial: [],
				conversation,
				turn_index: 1,
			});
			const judge = buildJudgeRequest("claude-opus-5-5", {
				goal: "g",
				transcript: conversation,
				rubric: {
					version: 1,
					criteria: [{ id: "invented_facts", description: "d", pass_at: 4 }],
				},
			});
			for (const body of [caller, judge]) {
				const bytes = Buffer.byteLength(JSON.stringify(body), "utf8");
				expect(estimateOf(body).max_input_tokens).toBeGreaterThanOrEqual(
					bytes + 1000,
				);
			}
			const reply = replyJudgeEstimate("claude-haiku-5-5", {
				read_back: text,
				reply: text,
			});
			expect(reply.max_input_tokens).toBeGreaterThanOrEqual(
				2 * Buffer.byteLength(text, "utf8"),
			);
		},
	);

	test.each(dense)(
		"%s: the receptionist's estimate is at least its request's UTF-8 bytes plus the allowance",
		async (_label, text) => {
			const { receptionistEstimate } = await import(
				"../../../src/evals/metered.js"
			);
			const request = {
				system: "s",
				messages: [{ role: "user", content: text }],
				tools: [],
				max_output_tokens: 400,
			} as unknown as Parameters<typeof receptionistEstimate>[1];
			expect(
				receptionistEstimate("claude-haiku-5-5", request).max_input_tokens,
			).toBeGreaterThanOrEqual(
				Buffer.byteLength(JSON.stringify(request), "utf8") + 2000,
			);
		},
	);
});
