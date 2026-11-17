import {
	estimateInputTokens,
	utf8Bytes,
} from "../adapters/eval_models/anthropic_request.js";
import { fallbackChainOf } from "../adapters/llm/anthropic_models.js";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
	type LlmRequest,
	LlmUnusableResponse,
	type ModelEffort,
	requestTokenCeiling,
} from "../adapters/llm/port.js";
import { replyJudgeRequestBody } from "../adapters/reply_judge/anthropic.js";
import {
	failedJudgement,
	type ReplyJudge,
	type ReplyJudgement,
	type ReplyJudgeObserver,
	type ReplyJudgeUsage,
} from "../adapters/reply_judge/port.js";
import {
	isTokenCount,
	type ModelUsage,
	type RequestEstimate,
	type SpendGuard,
	type SpendOutcome,
	SpendRefused,
} from "./ports.js";
import { loadPrices, type PriceTable, worstCaseUsd } from "./pricing.js";

/**
 * The receptionist's own model calls and reply checks, metered against a live run's budget. Their
 * adapters (src/adapters/llm, src/adapters/reply_judge) are wrapped here:
 * - input tokens arrive with cached and uncached together, so all input is charged at the
 *   cache-write rate: an upper bound, likely well above the real bill when caching works;
 * - MR-5: with server-side refusal fallbacks one request can bill several attempts, each at its
 *   own model's rate. The reservation covers every attempt in the chain (anthropic_models.ts),
 *   each at the dearest rate in it; a response a fallback served is charged at that dearest rate;
 *   a response that arrived but was not usable is charged the usage it read (only when it read
 *   none, the reservation);
 * - MR-9: the reservation's max_tokens is the configured effort's (live.ts passes it; when not
 *   given, the adapters' own default, low);
 * - the reply check reports the usage of any response that arrived (its observer); a check with
 *   no report is charged its reservation: the adapter's own body (built by its exported builder),
 *   priced by the same bytes-per-token rule as the caller's and judge's requests (at least one
 *   byte a token), and its max_tokens (reasoning included) as output, per attempt.
 * Each wrapper asks the budget first; a refused request is never sent (the receptionist sees a
 * model failure and takes its fallback; the reply check fails closed).
 */

/** What the meter must know of the adapter's configuration. Omitted: the worst case. */
export interface MeterOptions {
	/** The adapter's configured effort (default: the adapters' own default, low). */
	effort?: ModelEffort;
	/** The adapter's refusal-fallback setting (default: on, the costlier). */
	refusalFallbacks?: boolean;
	/** Prices for choosing the dearest model of a chain (default: evals/model_prices.yaml). */
	prices?: PriceTable;
}

/** One token per UTF-8 byte at most (an upper bound for any text), plus room for the adapter's own framing. */
const tokensOf = (value: unknown, allowance: number): number =>
	utf8Bytes(value) + allowance;

/**
 * Every attempt of a request's fallback chain, each at the dearest model's rate (MR-5). A model
 * without a price is the "dearest": the budget then refuses the request (never free).
 */
function chainEstimate(
	model: string,
	perAttempt: { max_input_tokens: number; max_output_tokens: number },
	options: MeterOptions,
): RequestEstimate {
	const chain = [
		model,
		...fallbackChainOf(model, options.refusalFallbacks ?? true),
	];
	if (chain.length === 1) return { model, ...perAttempt };
	const prices = options.prices ?? loadPrices();
	const cost = (m: string): number => {
		try {
			return worstCaseUsd(prices, { model: m, ...perAttempt });
		} catch {
			return Number.POSITIVE_INFINITY;
		}
	};
	let dearest = model;
	for (const m of chain) if (cost(m) > cost(dearest)) dearest = m;
	return {
		model: dearest,
		max_input_tokens: perAttempt.max_input_tokens * chain.length,
		max_output_tokens: perAttempt.max_output_tokens * chain.length,
	};
}

/** The worst case of one receptionist model request (the budget check and the dry run). */
export function receptionistEstimate(
	model: string,
	request: LlmRequest,
	options: MeterOptions = {},
): RequestEstimate {
	return chainEstimate(
		model,
		{
			max_input_tokens: tokensOf(request, 2000),
			// ME-12, MR-9: the adapter sends the reply budget plus its effort's reasoning allowance.
			max_output_tokens: requestTokenCeiling(request, options.effort ?? "low"),
		},
		options,
	);
}

/** Billed usage as the budget charges it, at `model`'s rate. */
function charged(
	model: string,
	usage: { input_tokens: number; output_tokens: number },
): SpendOutcome {
	const charge: ModelUsage = {
		model,
		input_tokens: 0,
		// Cached and uncached arrive summed: price all at the dearer rate.
		cache_creation_input_tokens: usage.input_tokens,
		cache_read_input_tokens: 0,
		output_tokens: usage.output_tokens,
	};
	return { kind: "usage", usage: charge };
}

const readable = (
	usage: { input_tokens: unknown; output_tokens: unknown } | undefined,
): usage is { input_tokens: number; output_tokens: number } =>
	usage !== undefined &&
	isTokenCount(usage.input_tokens) &&
	isTokenCount(usage.output_tokens);

export class MeteredLlmClient implements LlmClient {
	constructor(
		private readonly inner: LlmClient,
		private readonly model: string,
		private readonly spend: SpendGuard,
		private readonly options: MeterOptions = {},
	) {}

	stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent> {
		const estimate = receptionistEstimate(this.model, request, this.options);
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
		/** A fallback model ran: price at the dearest of the chain (the reservation's model). */
		const rate = (fallback: boolean): string =>
			fallback ? estimate.model : model;
		return (async function* () {
			let reported = false;
			try {
				for await (const event of events) {
					if (event.type === "done" && !reported) {
						reported = true;
						spend.afterRequest(
							"receptionist",
							readable(event.usage)
								? charged(rate(event.served_by_fallback === true), event.usage)
								: { kind: "unknown", estimate },
						);
					}
					yield event;
				}
			} catch (error) {
				if (!reported) {
					reported = true;
					spend.afterRequest(
						"receptionist",
						error instanceof LlmUnusableResponse && readable(error.usage)
							? charged(rate(error.served_by_fallback), error.usage)
							: error instanceof LlmError && error.kind === "rate_limit"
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
 * settings that make it largest, every attempt of its chain (ME-12, MR-5, MR-9). A contract test
 * (tests/contract/eval_models/review_round1.test.ts, F7) sends a real reply check to a fake
 * server and fails if the recorded worst case no longer covers the request actually built.
 */
export function replyJudgeEstimate(
	model: string,
	input: { read_back: string; reply: string },
	options: MeterOptions = {},
): RequestEstimate {
	// Sized with the longest effort word the reply check accepts ("medium"); max_tokens is the
	// configured effort's, else the adapters' default (low), as the adapter sends it.
	const body = replyJudgeRequestBody(model, input, {
		effort: "medium",
		refusalFallbacks: true,
	});
	const sent = replyJudgeRequestBody(model, input, {
		effort: options.effort ?? "low",
		refusalFallbacks: true,
	});
	return chainEstimate(
		model,
		{
			max_input_tokens: estimateInputTokens(body),
			max_output_tokens: Number(sent.max_tokens),
		},
		options,
	);
}

export class MeteredReplyJudge implements ReplyJudge {
	constructor(
		private readonly inner: ReplyJudge,
		private readonly model: string,
		private readonly spend: SpendGuard,
		private readonly options: MeterOptions = {},
	) {}

	async judge(
		input: { read_back: string; reply: string },
		signal: AbortSignal,
		observer?: ReplyJudgeObserver,
	): Promise<ReplyJudgement> {
		const estimate = replyJudgeEstimate(this.model, input, this.options);
		try {
			this.spend.beforeRequest("reply_judge", estimate);
		} catch {
			return failedJudgement("provider_error");
		}
		let usage: ReplyJudgeUsage | undefined;
		try {
			return await this.inner.judge(input, signal, {
				usage: (u) => {
					usage = u;
					observer?.usage(u);
				},
			});
		} finally {
			this.spend.afterRequest(
				"reply_judge",
				usage !== undefined && readable(usage)
					? charged(
							usage.served_by_fallback ? estimate.model : this.model,
							usage,
						)
					: { kind: "unknown", estimate },
			);
		}
	}
}
