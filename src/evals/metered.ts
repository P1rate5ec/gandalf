import {
	estimateInputTokens,
	utf8Bytes,
} from "../adapters/eval_models/anthropic_request.js";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
	type LlmRequest,
	requestTokenCeiling,
} from "../adapters/llm/port.js";
import { replyJudgeRequestBody } from "../adapters/reply_judge/anthropic.js";
import {
	failedJudgement,
	REPLY_JUDGE_MAX_TOKENS,
	type ReplyJudge,
	type ReplyJudgement,
} from "../adapters/reply_judge/port.js";
import {
	isTokenCount,
	type RequestEstimate,
	type SpendGuard,
	SpendRefused,
} from "./ports.js";

/**
 * The receptionist's own model calls and reply checks, metered against a live run's budget. Their
 * adapters (src/adapters/llm, src/adapters/reply_judge) are not the harness's to change, so they
 * are wrapped here:
 * - the receptionist's client reports input tokens with cached and uncached together, so its
 *   input is charged at the cache-write rate: an upper bound, likely well above the real bill
 *   when caching works;
 * - the reply judge reports no usage at all, so each check is charged at its worst case: the
 *   adapter's own request body (built by its exported builder, at the largest effort and with
 *   fallbacks), priced by the same bytes-per-token rule as the caller's and judge's requests (at
 *   least one byte a token), and all of its max_tokens (reasoning included) as output.
 * Each wrapper asks the budget first; a refused request is never sent (the receptionist sees a
 * model failure and takes its fallback; the reply check fails closed).
 */

/** One token per UTF-8 byte at most (an upper bound for any text), plus room for the adapter's own framing. */
const tokensOf = (value: unknown, allowance: number): number =>
	utf8Bytes(value) + allowance;

/** The worst case of one receptionist model request (the budget check and the dry run). */
export function receptionistEstimate(
	model: string,
	request: LlmRequest,
): RequestEstimate {
	return {
		model,
		max_input_tokens: tokensOf(request, 2000),
		// ME-12: the adapter sends the reply budget plus its reasoning allowance as max_tokens.
		max_output_tokens: requestTokenCeiling(request),
	};
}

export class MeteredLlmClient implements LlmClient {
	constructor(
		private readonly inner: LlmClient,
		private readonly model: string,
		private readonly spend: SpendGuard,
	) {}

	stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent> {
		const estimate = receptionistEstimate(this.model, request);
		try {
			this.spend.beforeRequest("receptionist", estimate);
		} catch (error) {
			throw new LlmError(
				"unavailable",
				error instanceof SpendRefused
					? error.message
					: "budget stop: the model has no price",
			);
		}
		const events = this.inner.stream(request, signal);
		const { spend, model } = this;
		return (async function* () {
			let reported = false;
			try {
				for await (const event of events) {
					if (event.type === "done" && !reported) {
						reported = true;
						spend.afterRequest(
							"receptionist",
							event.usage === undefined ||
								!isTokenCount(event.usage.input_tokens) ||
								!isTokenCount(event.usage.output_tokens)
								? { kind: "unknown", estimate }
								: {
										kind: "usage",
										usage: {
											model,
											input_tokens: 0,
											// Cached and uncached arrive summed: price all at the dearer rate.
											cache_creation_input_tokens: event.usage.input_tokens,
											cache_read_input_tokens: 0,
											output_tokens: event.usage.output_tokens,
										},
									},
						);
					}
					yield event;
				}
			} catch (error) {
				if (!reported) {
					reported = true;
					spend.afterRequest(
						"receptionist",
						error instanceof LlmError && error.kind === "rate_limit"
							? { kind: "not_billed" }
							: { kind: "unknown", estimate },
					);
				}
				throw error;
			} finally {
				if (!reported)
					spend.afterRequest("receptionist", { kind: "unknown", estimate });
			}
		})();
	}
}

/**
 * The worst case of one reply check: the adapter's own body, as built for this model, with the
 * settings that make it largest (ME-12). A contract test
 * (tests/contract/eval_models/review_round1.test.ts, F7) sends a real reply check to a fake
 * server and fails if the recorded worst case no longer covers the request actually built.
 */
export function replyJudgeEstimate(
	model: string,
	input: { read_back: string; reply: string },
): RequestEstimate {
	const body = replyJudgeRequestBody(model, input, {
		effort: "xhigh", // the longest effort word
		refusalFallbacks: true,
	});
	return {
		model,
		max_input_tokens: estimateInputTokens(body),
		max_output_tokens: REPLY_JUDGE_MAX_TOKENS,
	};
}

export class MeteredReplyJudge implements ReplyJudge {
	constructor(
		private readonly inner: ReplyJudge,
		private readonly model: string,
		private readonly spend: SpendGuard,
	) {}

	async judge(
		input: { read_back: string; reply: string },
		signal: AbortSignal,
	): Promise<ReplyJudgement> {
		const estimate = replyJudgeEstimate(this.model, input);
		try {
			this.spend.beforeRequest("reply_judge", estimate);
		} catch {
			return failedJudgement("provider_error");
		}
		try {
			return await this.inner.judge(input, signal);
		} finally {
			this.spend.afterRequest("reply_judge", { kind: "unknown", estimate });
		}
	}
}
