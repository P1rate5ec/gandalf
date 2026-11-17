/**
 * Model edge, fix round 1, the live run's meter (review of 486a911: MR-5, MR-9). With server-side
 * fallbacks one request can bill several attempts, each at its own model's rate: the reservation
 * covers every attempt in the chain at the dearest rate in it; a response that arrived but was
 * not usable is charged the usage it read; the reply check is charged what it reports.
 * The reviewer's spend probe (its review_probes.test.ts) is adopted inverted.
 */
import { describe, expect, test } from "vitest";
import {
	type LlmClient,
	type LlmEvent,
	type LlmRequest,
	LlmUnusableResponse,
	requestTokenCeiling,
} from "../../../src/adapters/llm/port.js";
import type {
	ReplyJudge,
	ReplyJudgeUsage,
} from "../../../src/adapters/reply_judge/port.js";
import {
	MeteredLlmClient,
	MeteredReplyJudge,
	receptionistEstimate,
	replyJudgeEstimate,
} from "../../../src/evals/metered.js";
import type {
	RequestEstimate,
	SpendGuard,
	SpendOutcome,
} from "../../../src/evals/ports.js";
import { loadPrices, worstCaseUsd } from "../../../src/evals/pricing.js";

const prices = loadPrices();
const request: LlmRequest = {
	system: "s",
	messages: [{ role: "user", text: "hi" }],
	tools: [],
	max_output_tokens: 400,
};

function recording(): SpendGuard & {
	before: RequestEstimate[];
	after: SpendOutcome[];
} {
	const before: RequestEstimate[] = [];
	const after: SpendOutcome[] = [];
	return {
		before,
		after,
		beforeRequest: (_role, estimate) => {
			before.push(estimate);
		},
		afterRequest: (_role, outcome) => {
			after.push(outcome);
		},
	};
}

const single = (model: string, effort: "low" | "max" = "max") =>
	receptionistEstimate(model, request, {
		effort,
		refusalFallbacks: false,
		prices,
	});

describe("MR-5 the reservation covers every attempt in the fallback chain, at the dearest rate", () => {
	test("Opus 5.5 with fallbacks: three attempts (Opus 5.5, then Opus 5 or Opus 4.8), priced as the dearer Opus 5", () => {
		const one = single("claude-opus-5-5", "low");
		const chain = receptionistEstimate("claude-opus-5-5", request, {
			effort: "low",
			refusalFallbacks: true,
			prices,
		});
		expect(chain.model).toBe("claude-opus-5");
		expect(chain.max_output_tokens).toBe(3 * one.max_output_tokens);
		expect(chain.max_input_tokens).toBe(3 * one.max_input_tokens);
		expect(worstCaseUsd(prices, chain)).toBeGreaterThan(
			3 * worstCaseUsd(prices, one),
		);
	});

	test("Haiku 5.5 has no server-side fallback: one attempt at its own rate", () => {
		const estimate = receptionistEstimate("claude-haiku-5-5", request, {
			effort: "low",
			refusalFallbacks: true,
			prices,
		});
		expect(estimate).toEqual(single("claude-haiku-5-5", "low"));
	});

	test("Fable 5.2 falls back to cheaper models: three attempts, all at Fable's own rate", () => {
		const estimate = receptionistEstimate("claude-fable-5-2", request, {
			effort: "low",
			refusalFallbacks: true,
			prices,
		});
		expect(estimate.model).toBe("claude-fable-5-2");
		expect(estimate.max_output_tokens).toBe(
			3 * single("claude-fable-5-2", "low").max_output_tokens,
		);
	});

	test("the reservation follows the configured effort (MR-9); with none given, the adapters' default, low", () => {
		expect(
			receptionistEstimate("claude-haiku-5-5", request, {
				effort: "xhigh",
				prices,
			}).max_output_tokens,
		).toBe(400 + 64_000);
		expect(
			receptionistEstimate("claude-haiku-5-5", request, { prices })
				.max_output_tokens,
		).toBe(400 + 4096);
	});

	test("the meter reserves the chain before it sends", async () => {
		const spend = recording();
		const inner: LlmClient = {
			stream: async function* (): AsyncGenerator<LlmEvent> {
				yield { type: "done", usage: { input_tokens: 1, output_tokens: 1 } };
			},
		};
		const metered = new MeteredLlmClient(inner, "claude-opus-5-5", spend, {
			effort: "low",
			refusalFallbacks: true,
			prices,
		});
		for await (const _ of metered.stream(
			request,
			new AbortController().signal,
		)) {
			// drain
		}
		expect(spend.before[0]?.model).toBe("claude-opus-5");
		expect(spend.before[0]?.max_output_tokens).toBe(
			3 * requestTokenCeiling(request, "low"),
		);
	});
});

describe("MR-5 an unusable response is charged the usage it read", () => {
	test("a refusal after a fallback: every attempt's tokens are charged, at the dearest rate (the reviewer's probe, inverted)", async () => {
		const spend = recording();
		const inner: LlmClient = {
			stream: async function* (): AsyncGenerator<LlmEvent> {
				yield* [];
				throw new LlmUnusableResponse("stop_refusal", "cyber", {
					usage: { input_tokens: 6000, output_tokens: 8000 },
					served_by_fallback: true,
					// Superseded in fix round 2 (MR2-1): a fallback with no serving model named is
					// charged the reservation; a chain model is named so the chain's rate applies.
					served_model: "claude-opus-4-8",
				});
			},
		};
		const metered = new MeteredLlmClient(inner, "claude-opus-5-5", spend, {
			prices,
		});
		await expect(async () => {
			for await (const _ of metered.stream(
				request,
				new AbortController().signal,
			)) {
				// drain
			}
		}).rejects.toBeInstanceOf(LlmUnusableResponse);
		expect(spend.after).toEqual([
			{
				kind: "usage",
				usage: {
					model: "claude-opus-5",
					input_tokens: 0,
					cache_creation_input_tokens: 6000,
					cache_read_input_tokens: 0,
					output_tokens: 8000,
				},
			},
		]);
	});

	test("an unusable response that read no usage is charged the reservation", async () => {
		const spend = recording();
		const inner: LlmClient = {
			stream: async function* (): AsyncGenerator<LlmEvent> {
				yield* [];
				throw new LlmUnusableResponse("tool_input_unparseable");
			},
		};
		const metered = new MeteredLlmClient(inner, "claude-haiku-5-5", spend, {
			prices,
		});
		await expect(async () => {
			for await (const _ of metered.stream(
				request,
				new AbortController().signal,
			)) {
				// drain
			}
		}).rejects.toBeInstanceOf(LlmUnusableResponse);
		expect(spend.after[0]?.kind).toBe("unknown");
	});

	test("a clean response a fallback served is priced at the dearest model of the chain", async () => {
		const spend = recording();
		const inner: LlmClient = {
			stream: async function* (): AsyncGenerator<LlmEvent> {
				yield {
					type: "done",
					usage: { input_tokens: 10, output_tokens: 20 },
					served_by_fallback: true,
					// Superseded in fix round 2 (MR2-1): as above, a chain model is named.
					served_model: "claude-opus-4-8",
				};
			},
		};
		const metered = new MeteredLlmClient(inner, "claude-opus-5-5", spend, {
			prices,
		});
		for await (const _ of metered.stream(
			request,
			new AbortController().signal,
		)) {
			// drain
		}
		expect(spend.after[0]).toMatchObject({
			kind: "usage",
			usage: { model: "claude-opus-5", output_tokens: 20 },
		});
	});
});

describe("MR-5 the reply check: the chain reserved, the reported usage charged", () => {
	const input = { read_back: "Tuesday at ten?", reply: "Yes." };

	test("the estimate covers the chain and the largest max_tokens the configured effort allows", () => {
		const low = replyJudgeEstimate("claude-opus-5-5", input, {
			effort: "low",
			refusalFallbacks: false,
			prices,
		});
		expect(low.max_output_tokens).toBe(1024);
		const chain = replyJudgeEstimate("claude-opus-5-5", input, {
			effort: "high",
			refusalFallbacks: true,
			prices,
		});
		expect(chain.model).toBe("claude-opus-5");
		expect(chain.max_output_tokens).toBe(3 * 16_000);
	});

	test("a reported usage is charged as usage; none reported is charged the reservation", async () => {
		const reporting = (u: ReplyJudgeUsage | undefined): ReplyJudge => ({
			judge: async (_i, _s, observer) => {
				if (u !== undefined) observer?.usage(u);
				return { verdict: "agreed", failed: false };
			},
		});
		const spend = recording();
		await new MeteredReplyJudge(
			reporting({
				input_tokens: 80,
				output_tokens: 530,
				served_by_fallback: true,
				// Superseded in fix round 2 (MR2-1): as above, a chain model is named.
				served_model: "claude-opus-4-8",
			}),
			"claude-opus-5-5",
			spend,
			{ prices },
		).judge(input, new AbortController().signal);
		await new MeteredReplyJudge(
			reporting(undefined),
			"claude-opus-5-5",
			spend,
			{
				prices,
			},
		).judge(input, new AbortController().signal);
		expect(spend.after[0]).toEqual({
			kind: "usage",
			usage: {
				model: "claude-opus-5",
				input_tokens: 0,
				cache_creation_input_tokens: 80,
				cache_read_input_tokens: 0,
				output_tokens: 530,
			},
		});
		expect(spend.after[1]?.kind).toBe("unknown");
	});
});
