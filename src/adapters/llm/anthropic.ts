/**
 * Anthropic (Claude) implementation of the LlmClient port, using the official SDK.
 *
 * NEVER RUN AGAINST THE REAL PROVIDER. No API key exists on this machine. This adapter is
 * exercised only by contract tests against a local fake provider whose Server-Sent-Event frames
 * follow the installed SDK's own stream event types (tests/contract/llm/). Real-provider
 * behaviour (acceptance of this request shape, latency, cache hit rates, error bodies) is
 * unverified; the request shape rests on the claude-api reference (bundled copy 2.1.325) and
 * the installed SDK's types (@anthropic-ai/sdk 1.8.0, API version 2026-10-21).
 *
 * Split along three seams (MR-10): the request is built in anthropic_body.ts (ME-1 to ME-3, ME-6,
 * ME-7's replay rules, ME-8); the stream is read in anthropic_reader.ts (ME-4, ME-5, ME-12); errors
 * are mapped in anthropic_errors.ts (ME-9). This module owns the SDK client and one call:
 * - per model (anthropic_models.ts): `fallbacks: "default"` on the beta endpoint where the model
 *   has server-side fallbacks and configuration allows it (ME-10). An unknown model gets the
 *   conservative request and one warning;
 * - one deadline, `timeoutMs`, over the whole call: headers, every streamed event and the
 *   backstop's resend (MR-7). The SDK's own timeout covers only the wait for headers;
 * - the response: text before the first tool block streams as it arrives; from the first tool
 *   block on, events are held and released, in order, only on a clean stop (`end_turn`,
 *   `tool_use`). Anything else is an LlmUnusableResponse with its reason, carrying the usage
 *   read when the message's end was reached (MR-5), and nothing held is released;
 * - a response with a tool call returns its own content (reasoning blocks included) on `done`,
 *   bound to a digest of the exact prefix it answered (ME-7); a clean response a fallback model
 *   served says so on `done` (MR-5).
 * Two backstops, both from the reference: a 400 on a request that carried reasoning blocks is
 * resent once without any of them (warned, counted), and the response to that resend is marked so
 * later rounds of the turn leave the refused blocks out too (MR-6); and a response served by a
 * fallback model says in its warning how many reasoning blocks were sent, since the API drops
 * blocks a fallback model cannot read without saying so.
 *
 * SDK retries are 0 (the dialogue loop owns its one retry; the only resend here is the reasoning
 * backstop above, on a 400 only); the SDK's own logging is off.
 */
import Anthropic from "@anthropic-ai/sdk";
import {
	type BodySettings,
	buildBody,
	type CapturedContent,
	PROVIDER,
} from "./anthropic_body.js";
import { abortedError, toLlmError } from "./anthropic_errors.js";
import {
	type AdapterLogger,
	capabilitiesOf,
	type ModelCapabilities,
	SERVED_BY_FALLBACK_EVENT,
	SERVER_FALLBACK_BETA,
	UNKNOWN_MODEL_EVENT,
} from "./anthropic_models.js";
import { ResponseReader } from "./anthropic_reader.js";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
	type LlmRequest,
	type ModelEffort,
	type ProviderTurnContent,
} from "./port.js";

export interface AnthropicLlmOptions {
	apiKey: string;
	/** Model id, from configuration. */
	model: string;
	/** The deadline of one model call, the whole stream included (MR-7). */
	timeoutMs: number;
	/** Reasoning effort where the model supports it. Default "low" (ME-2). */
	effort?: ModelEffort;
	/** Server-side refusal fallbacks where the model supports them. Default true (ME-10). */
	refusalFallbacks?: boolean;
	/** Where the adapter's two warnings go (unknown model, served by fallback). */
	logger?: AdapterLogger;
	/** SDK-level retries. Default 0: the dialogue loop owns the single retry. */
	maxRetries?: number;
	/** Override the API origin (used by contract tests). */
	baseURL?: string;
}

const NO_LOGGER: AdapterLogger = { warn: () => undefined };

export class AnthropicLlmClient implements LlmClient {
	/** Private class field: holds the key, invisible to util.inspect and JSON. */
	readonly #client: Anthropic;
	private readonly model: string;
	private readonly timeoutMs: number;
	private readonly maxRetries: number;
	private readonly effort: ModelEffort;
	private readonly capabilities: ModelCapabilities;
	private readonly fallbacks: boolean;
	private readonly logger: AdapterLogger;

	constructor(options: AnthropicLlmOptions) {
		this.model = options.model;
		this.timeoutMs = options.timeoutMs;
		this.maxRetries = options.maxRetries ?? 0;
		this.effort = options.effort ?? "low";
		this.logger = options.logger ?? NO_LOGGER;
		const { known, capabilities } = capabilitiesOf(options.model);
		this.capabilities = capabilities;
		this.fallbacks =
			capabilities.server_fallbacks && (options.refusalFallbacks ?? true);
		if (!known)
			this.logger.warn(
				{ event: UNKNOWN_MODEL_EVENT, model: options.model },
				"model id not in the capability table; sending the conservative request shape",
			);
		this.#client = new Anthropic({
			apiKey: options.apiKey,
			timeout: options.timeoutMs,
			maxRetries: this.maxRetries,
			logLevel: "off",
			...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
		});
	}

	/** Never serialize the SDK client (it holds the key). */
	toJSON(): Record<string, unknown> {
		return {
			provider: PROVIDER,
			model: this.model,
			effort: this.effort,
			refusal_fallbacks: this.fallbacks,
			timeout_ms: this.timeoutMs,
			max_retries: this.maxRetries,
		};
	}

	async *stream(
		request: LlmRequest,
		signal: AbortSignal,
	): AsyncGenerator<LlmEvent> {
		if (signal.aborted) throw abortedError(signal);
		// MR-7: one deadline over the whole call. The caller's abort stays an abort.
		const deadline = new AbortController();
		let timedOut = false;
		const onAbort = (): void => deadline.abort(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		const timer = setTimeout(() => {
			timedOut = true;
			deadline.abort();
		}, this.timeoutMs);
		try {
			yield* this.run(request, deadline.signal);
		} catch (error) {
			if (timedOut && !signal.aborted)
				throw new LlmError("timeout", "model call timed out", {
					detail: "timeout",
				});
			throw toLlmError(error, signal);
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", onAbort);
		}
	}

	private settings(): BodySettings {
		return {
			model: this.model,
			effort: this.effort,
			capabilities: this.capabilities,
			logger: this.logger,
		};
	}

	/** One streaming request, on the beta endpoint only when fallbacks are in effect. */
	private async create(
		body: Record<string, unknown>,
		signal: AbortSignal,
	): Promise<AsyncIterable<unknown>> {
		const options = { signal, timeout: this.timeoutMs };
		return this.fallbacks
			? await this.#client.beta.messages.create(
					{
						...body,
						betas: [SERVER_FALLBACK_BETA],
						fallbacks: "default",
					} as unknown as Anthropic.Beta.Messages.MessageCreateParamsStreaming,
					options,
				)
			: await this.#client.messages.create(
					body as unknown as Anthropic.Messages.MessageCreateParamsStreaming,
					options,
				);
	}

	private async *run(
		request: LlmRequest,
		signal: AbortSignal,
	): AsyncGenerator<LlmEvent> {
		let built = buildBody(this.settings(), request, false);
		let events: AsyncIterable<unknown>;
		try {
			events = await this.create(built.body, signal);
		} catch (error) {
			// ME-7, the reference's own recovery for a replayed block the API will not take (a 400,
			// decided before any output): send once more with every reasoning block left out.
			// Text and tool calls stay. Only when the request carried such blocks.
			if (
				!(error instanceof Anthropic.BadRequestError) ||
				built.reasoning === 0 ||
				signal.aborted
			)
				throw error;
			this.logger.warn(
				{
					event: "reasoning_blocks_refused_resent_without",
					blocks: built.reasoning,
				},
				"the provider refused the request carrying reasoning blocks; resent without them",
			);
			built = buildBody(this.settings(), request, true);
			events = await this.create(built.body, signal);
		}
		const { prefix, stripped } = built;
		const reader = new ResponseReader();
		for await (const event of events) {
			for (const out of reader.read(event)) yield out;
			if (reader.finished) break;
		}
		// The SDK ends the iteration quietly on abort; surface it.
		if (signal.aborted) throw abortedError(signal);
		if (!reader.finished) throw reader.unusable("stream_incomplete");
		if (this.fallbacks && reader.servedByFallback)
			this.logger.warn(
				{
					event: SERVED_BY_FALLBACK_EVENT,
					requested_model: this.model,
					served_model: reader.servedModel,
					// A fallback model may not read the requested model's reasoning blocks; the API
					// then drops them without saying so. Counted here so the loss is never silent.
					...(built.reasoning > 0
						? { reasoning_blocks_sent: built.reasoning }
						: {}),
				},
				"a fallback model served this response",
			);
		const usage = reader.usage();
		const content: ProviderTurnContent | undefined = reader.hasToolCall
			? {
					provider: PROVIDER,
					data: {
						blocks: reader.echoBlocks(),
						prefix,
						...(stripped ? { stripped: true as const } : {}),
					} satisfies CapturedContent,
				}
			: undefined;
		for (const held of reader.held) yield held;
		yield {
			type: "done",
			usage,
			...(content === undefined ? {} : { content }),
			...(reader.servedByFallback ? { served_by_fallback: true as const } : {}),
			...(reader.servedByFallback && reader.servedModel !== undefined
				? { served_model: reader.servedModel }
				: {}),
		};
	}
}
