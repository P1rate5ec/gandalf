/**
 * ME-12 (and ME-3's consequence): reasoning tokens are output tokens. The live run's budget
 * reserves, before each request, the worst case the adapter can actually be billed for: the
 * full max_tokens it now sends (reply budget plus reasoning allowance), and for the reply check
 * its sized limit and its real body (the verdict schema included).
 */
import { describe, expect, test } from "vitest";
import { estimateInputTokens } from "../../../src/adapters/eval_models/anthropic_request.js";
import {
	type LlmRequest,
	requestTokenCeiling,
} from "../../../src/adapters/llm/port.js";
import { replyJudgeRequestBody } from "../../../src/adapters/reply_judge/anthropic.js";
import { REPLY_JUDGE_MAX_TOKENS } from "../../../src/adapters/reply_judge/port.js";
import {
	receptionistEstimate,
	replyJudgeEstimate,
} from "../../../src/evals/metered.js";

const request: LlmRequest = {
	system: "s",
	messages: [{ role: "user", text: "hi" }],
	tools: [],
	max_output_tokens: 400,
};

describe("ME-12 the spend reservation covers reasoning", () => {
	// MR-5 (review round 1) superseded the bare estimate: with fallbacks on it covers every
	// attempt of the chain (model_edge_spend_round1.test.ts); one attempt is checked here.
	test("the receptionist's estimate reserves the max_tokens the adapter sends", () => {
		expect(
			receptionistEstimate("claude-opus-5-5", request, {
				refusalFallbacks: false,
			}).max_output_tokens,
		).toBe(requestTokenCeiling(request));
		expect(requestTokenCeiling(request)).toBeGreaterThan(400);
	});

	test.each([
		"claude-opus-5-5",
		"claude-sonnet-5-5",
		"claude-haiku-5-5",
		"some-unknown-model",
	])(
		"%s: the reply check's estimate covers its sized limit and its real body",
		(model) => {
			const input = { read_back: "Tuesday at ten?", reply: "ｙｅｓ <reply>" };
			const estimate = replyJudgeEstimate(model, input);
			expect(estimate.max_output_tokens).toBeGreaterThanOrEqual(
				REPLY_JUDGE_MAX_TOKENS,
			);
			for (const effort of ["low", "max"] as const)
				for (const refusalFallbacks of [true, false])
					expect(estimate.max_input_tokens).toBeGreaterThanOrEqual(
						estimateInputTokens(
							replyJudgeRequestBody(model, input, { effort, refusalFallbacks }),
						),
					);
		},
	);
});
