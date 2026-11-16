import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { LlmError, type LlmEvent } from "../../../src/adapters/llm/port.js";
import {
	EnvError,
	EVAL_DEFAULT_MODELS,
	loadEnv,
} from "../../../src/config/env.js";
import { Budget } from "../../../src/evals/budget.js";
import { resolveLiveEvalProviders } from "../../../src/evals/live.js";
import {
	MeteredLlmClient,
	MeteredReplyJudge,
} from "../../../src/evals/metered.js";
import { loadPrices } from "../../../src/evals/pricing.js";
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

describe("configuration (src/config/env.ts)", () => {
	test("caller and judge models default to the one place defaults live", () => {
		const env = loadEnv({});
		expect(env.EVAL_CALLER_MODEL).toBe(EVAL_DEFAULT_MODELS.caller);
		expect(env.EVAL_JUDGE_MODEL).toBe(EVAL_DEFAULT_MODELS.judge);
		expect(EVAL_DEFAULT_MODELS).toEqual({
			caller: "claude-haiku-5-5",
			judge: "claude-opus-5-5",
		});
		expect(env.EVAL_CALLER_PROVIDER).toBeUndefined();
		expect(env.EVAL_CALLER_TIMEOUT_MS).toBe(30_000);
		expect(env.EVAL_JUDGE_TIMEOUT_MS).toBe(600_000); // review fix F5: streamed, whole response
	});

	test("a provider for either role needs the receptionist's key variable, ANTHROPIC_API_KEY", () => {
		for (const role of ["EVAL_CALLER_PROVIDER", "EVAL_JUDGE_PROVIDER"]) {
			const error = (() => {
				try {
					loadEnv({ [role]: "anthropic" });
				} catch (e) {
					return e;
				}
			})();
			expect(error).toBeInstanceOf(EnvError);
			expect((error as EnvError).problems).toEqual([
				`ANTHROPIC_API_KEY is required when ${role} is anthropic`,
			]);
		}
	});

	test("an unsupported provider names the variable, never the value; the key is redacted when serialized", () => {
		let message = "";
		try {
			loadEnv({ EVAL_JUDGE_PROVIDER: "totally-other-vendor" });
		} catch (e) {
			message = (e as Error).message;
		}
		expect(message).toContain("EVAL_JUDGE_PROVIDER has an invalid value");
		expect(message).not.toContain("totally-other-vendor");
		expect(JSON.stringify(loadEnv(full))).not.toContain(KEY);
	});
});

describe("resolveLiveEvalProviders", () => {
	test("with everything configured and priced it is ready, with the configured models", () => {
		const live = resolveLiveEvalProviders(
			{ ...full, EVAL_CALLER_MODEL: "claude-sonnet-5-5" },
			receptionistOk,
		);
		expect(live.ok).toBe(true);
		if (!live.ok) return;
		expect(live.models).toEqual({
			caller: "claude-sonnet-5-5",
			judge: EVAL_DEFAULT_MODELS.judge,
			receptionist: "claude-sonnet-5-5",
			reply_judge: "claude-sonnet-5-5",
		});
		expect(live.caller.model).toBe("claude-sonnet-5-5");
		expect(live.judge.name).toBe(`anthropic ${EVAL_DEFAULT_MODELS.judge}`);
		expect(live.judge_deadline_ms).toBeGreaterThanOrEqual(600_000);
		for (const thing of [
			live.caller,
			live.judge,
			live.receptionist,
			live.reply_judge,
		])
			expect(
				inspect(thing, { depth: 6, showHidden: true }) + JSON.stringify(thing),
			).not.toContain(KEY);
	});

	test("names exactly what is missing: one role's provider", () => {
		const { EVAL_JUDGE_PROVIDER: _, ...noJudge } = full;
		const live = resolveLiveEvalProviders(noJudge, receptionistOk);
		expect(live).toEqual({
			ok: false,
			missing: [
				"judge model: EVAL_JUDGE_PROVIDER (unset; supported: anthropic)",
			],
		});
	});

	test("names exactly what is missing: the key, by name only", () => {
		const { ANTHROPIC_API_KEY: _, ...noKey } = full;
		const live = resolveLiveEvalProviders(noKey, {
			ok: false,
			missing: ["ANTHROPIC_API_KEY"],
		});
		expect(live.ok).toBe(false);
		if (live.ok) return;
		expect(live.missing).toEqual([
			"receptionist model: ANTHROPIC_API_KEY",
			"configuration: ANTHROPIC_API_KEY is required when LLM_PROVIDER is anthropic",
			"configuration: ANTHROPIC_API_KEY is required when EVAL_CALLER_PROVIDER is anthropic",
			"configuration: ANTHROPIC_API_KEY is required when EVAL_JUDGE_PROVIDER is anthropic",
		]);
	});

	test("a configured model with no price is BLOCKED, not free", () => {
		const live = resolveLiveEvalProviders(
			{ ...full, EVAL_JUDGE_MODEL: "claude-unpriced-9" },
			receptionistOk,
		);
		expect(live.ok).toBe(false);
		if (live.ok) return;
		expect(live.missing).toEqual([
			"price: no entry for model claude-unpriced-9 in evals/model_prices.yaml (taken 2026-11-16); a run is never costed as free",
		]);
	});

	test("the key value is in no missing line", () => {
		const live = resolveLiveEvalProviders(
			{ ...full, EVAL_CALLER_PROVIDER: "nope", LLM_MODEL: "claude-unpriced-1" },
			receptionistOk,
		);
		expect(live.ok).toBe(false);
		if (live.ok) return;
		expect(live.missing.join("\n")).not.toContain(KEY);
		expect(live.missing.join("\n")).toContain(
			"EVAL_CALLER_PROVIDER has an invalid value",
		);
	});
});

describe("metering the receptionist's own calls", () => {
	const prices = loadPrices();
	const request = {
		system: "s",
		messages: [{ role: "user" as const, text: "hi" }],
		tools: [],
		max_output_tokens: 300,
	};
	const answering = (usage?: {
		input_tokens: number;
		output_tokens: number;
	}) => ({
		stream: () =>
			(async function* (): AsyncGenerator<LlmEvent> {
				yield { type: "text_delta", text: "Hello." };
				yield usage === undefined ? { type: "done" } : { type: "done", usage };
			})(),
	});

	async function drain(it: AsyncIterable<LlmEvent>): Promise<LlmEvent[]> {
		const out: LlmEvent[] = [];
		for await (const e of it) out.push(e);
		return out;
	}

	test("usage is charged with all input at the cache-write rate (an upper bound)", async () => {
		const budget = new Budget(1, prices);
		const client = new MeteredLlmClient(
			answering({ input_tokens: 1_000, output_tokens: 100 }),
			"claude-opus-5-5",
			budget,
		);
		expect(
			await drain(client.stream(request, new AbortController().signal)),
		).toHaveLength(2);
		expect(budget.totals().by_role.receptionist.usd).toBeCloseTo(
			(1000 * 5 + 100 * 20) / 1e6,
			12,
		);
	});

	test("a request over budget is refused before the inner client is called", async () => {
		const budget = new Budget(0.0001, prices);
		let called = 0;
		const client = new MeteredLlmClient(
			{
				stream: () => {
					called += 1;
					return answering().stream();
				},
			},
			"claude-opus-5-5",
			budget,
		);
		expect(() => client.stream(request, new AbortController().signal)).toThrow(
			LlmError,
		);
		expect(called).toBe(0);
		expect(budget.stop?.role).toBe("receptionist");
	});

	test("a done without usage, or a failure, is charged at the worst case", async () => {
		const budget = new Budget(1, prices);
		await drain(
			new MeteredLlmClient(answering(), "claude-haiku-5-5", budget).stream(
				request,
				new AbortController().signal,
			),
		);
		const failing = new MeteredLlmClient(
			{
				stream: () =>
					(async function* (): AsyncGenerator<LlmEvent> {
						yield* [];
						throw new LlmError("timeout", "t");
					})(),
			},
			"claude-haiku-5-5",
			budget,
		);
		await expect(
			drain(failing.stream(request, new AbortController().signal)),
		).rejects.toThrow(LlmError);
		const r = budget.totals().by_role.receptionist;
		expect(r.requests).toBe(2);
		expect(r.estimated_usd).toBeCloseTo(r.usd, 12);
		expect(r.usd).toBeGreaterThan(0);
	});

	test("a reply check over budget fails closed without calling the judge", async () => {
		const budget = new Budget(0.0000001, prices);
		let called = 0;
		const judge = new MeteredReplyJudge(
			{
				judge: async () => {
					called += 1;
					return { verdict: "agreed", failed: false };
				},
			},
			"claude-opus-5-5",
			budget,
		);
		expect(
			await judge.judge(
				{ read_back: "r", reply: "yes" },
				new AbortController().signal,
			),
		).toEqual({
			verdict: "unclear",
			failed: true,
			failure_kind: "provider_error",
		});
		expect(called).toBe(0);
	});
});
