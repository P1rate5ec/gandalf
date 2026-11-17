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
 * The request (ME-1 to ME-3, ME-6, ME-8, ME-10):
 * - no sampling parameter: the port has none and nothing is copied from it;
 * - per model (anthropic_models.ts): `thinking: {type: "adaptive"}` and `output_config.effort`
 *   from configuration (default low); strict tools whose schemas pass through the SDK's own
 *   strict-schema transform; `fallbacks: "default"` on the beta endpoint where the model has
 *   server-side fallbacks and configuration allows it. An unknown model gets none of these and
 *   one warning;
 * - `max_tokens` is the reply budget plus REASONING_ALLOWANCE_TOKENS;
 * - never `tool_choice`, never an assistant prefill: a request whose first or last message would
 *   be the assistant's is refused before it is sent.
 *
 * The response (ME-4, ME-5, ME-7, ME-12): text before the first tool block streams as it arrives.
 * From the first tool block on, events are held; they are released, in order, only when the
 * message ends with `end_turn` or `tool_use`. Any other stop, a missing stop, a malformed tool
 * block or a broken stream is an LlmUnusableResponse with its reason, and nothing held is
 * released (no tool call from it reaches the caller). For a refusal only the category is kept.
 *
 * Reasoning blocks (ME-7): a response with a tool call returns its own content (reasoning blocks
 * included) on `done`, bound to a digest of the exact prefix it answered. Inside the same caller
 * turn, an assistant message carrying that content is sent back unchanged when the prefix still
 * matches; from the first message whose prefix changed, reasoning blocks are left out (a trailing
 * run, which the reference says keeps the rest valid) and a warning counts them. Assistant
 * messages of earlier caller turns go back as spoken (text and tool calls), never with reasoning.
 * Two backstops, both from the reference: a 400 on a request that carried reasoning blocks is
 * resent once without any of them (warned, counted); and a response served by a fallback model
 * says in its warning how many reasoning blocks were sent, since the API drops blocks a fallback
 * model cannot read without saying so.
 *
 * Failure mapping (ME-9), most specific first; every message is fixed text and no provider error
 * is kept as `cause`:
 *   caller abort ............................ aborted
 *   connection timeout, HTTP 408 ............ timeout
 *   other connection failure ................ unavailable / connection
 *   HTTP 400, 401, 403, 404, 413, other 4xx . invalid_response / bad_request, authentication, ...
 *   HTTP 429 ................................ rate_limit
 *   HTTP 529 ................................ unavailable / overloaded
 *   other HTTP 5xx .......................... unavailable / server_error
 *   SSE `error` event ....................... rate_limit or unavailable / stream_error
 *   malformed JSON on the stream ............ invalid_response / malformed_data
 *   anything else ........................... unavailable
 * SDK retries are 0 (the dialogue loop owns its one retry; the only resend here is the reasoning
 * backstop above, on a 400 only); the SDK's own logging is off.
 */
import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import {
	type AdapterLogger,
	capabilitiesOf,
	type ModelCapabilities,
	refusalCategoryOf,
	SERVED_BY_FALLBACK_EVENT,
	SERVER_FALLBACK_BETA,
	UNKNOWN_MODEL_EVENT,
} from "./anthropic_models.js";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
	type LlmFailureDetail,
	type LlmMessage,
	type LlmRequest,
	LlmUnusableResponse,
	type ModelEffort,
	type ProviderTurnContent,
	requestTokenCeiling,
	type UnusableReason,
} from "./port.js";

export interface AnthropicLlmOptions {
	apiKey: string;
	/** Model id, from configuration. */
	model: string;
	/** The request timeout (the SDK's), per model call. */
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

type Block = Record<string, unknown>;
type Usage = { input_tokens: number; output_tokens: number };

const CACHE = { type: "ephemeral" } as const;
const PROVIDER = "anthropic";
const REASONING = new Set(["thinking", "redacted_thinking"]);
const NO_LOGGER: AdapterLogger = { warn: () => undefined };

/** What `done.content.data` holds for this adapter. */
interface CapturedContent {
	blocks: Block[];
	/** sha256 of the model, system, tools and messages the response answered. */
	prefix: string;
}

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
		try {
			yield* this.run(request, signal);
		} catch (error) {
			throw toLlmError(error, signal);
		}
	}

	private body(
		request: LlmRequest,
		stripReasoning: boolean,
	): {
		body: Record<string, unknown>;
		prefix: string;
		/** Reasoning blocks the messages carry (replayed within the turn). */
		reasoning: number;
	} {
		const caps = this.capabilities;
		const tools = request.tools.map((tool, index, all) => ({
			name: tool.name,
			description: tool.description,
			input_schema: caps.structured_outputs
				? strictSchema(tool.input_schema)
				: structuredClone(tool.input_schema),
			...(caps.structured_outputs ? { strict: true } : {}),
			// One breakpoint on the last tool caches the whole tool list.
			...(index === all.length - 1 ? { cache_control: CACHE } : {}),
		}));
		const system = [
			{ type: "text", text: request.system, cache_control: CACHE },
		];
		const messages = this.messages(
			request.messages,
			system,
			tools,
			stripReasoning,
		);
		const body: Record<string, unknown> = {
			model: this.model,
			max_tokens: requestTokenCeiling(request),
			system,
			messages: messages.params,
			...(tools.length > 0 ? { tools } : {}),
			...(caps.adaptive_thinking ? { thinking: { type: "adaptive" } } : {}),
			...(caps.effort ? { output_config: { effort: this.effort } } : {}),
			stream: true,
		};
		return {
			body,
			prefix: digest(this.model, system, tools, messages.params),
			reasoning: messages.params
				.flatMap((m) => m.content)
				.filter((b) => REASONING.has(String(b.type))).length,
		};
	}

	/** The provider's messages for a request, with in-turn reasoning blocks where still valid (ME-7). */
	private messages(
		messages: readonly LlmMessage[],
		system: unknown,
		tools: unknown,
		stripReasoning: boolean,
	): { params: { role: string; content: Block[] }[] } {
		const out: { role: string; content: Block[] }[] = [];
		const push = (role: "user" | "assistant", blocks: Block[]): void => {
			const last = out[out.length - 1];
			if (last !== undefined && last.role === role)
				last.content.push(...blocks);
			else if (blocks.length > 0) out.push({ role, content: [...blocks] });
		};
		let lastUser = -1;
		messages.forEach((m, i) => {
			if (m.role === "user") lastUser = i;
		});
		let stale = stripReasoning;
		let dropped = 0;
		messages.forEach((message, i) => {
			if (message.role === "user") {
				push("user", [{ type: "text", text: message.text }]);
				return;
			}
			if (message.role === "tool") {
				push("user", [
					{
						type: "tool_result",
						tool_use_id: message.tool_call_id,
						content: message.content,
						is_error: message.is_error,
					},
				]);
				return;
			}
			const captured =
				i > lastUser
					? capturedOf(message.provider_content, message)
					: undefined;
			if (captured === undefined) {
				push("assistant", spokenBlocks(message));
				return;
			}
			if (!stale && captured.prefix !== digest(this.model, system, tools, out))
				stale = true;
			if (!stale) {
				push("assistant", structuredClone(captured.blocks));
				return;
			}
			const kept = captured.blocks.filter(
				(b) => !REASONING.has(String(b.type)),
			);
			dropped += captured.blocks.length - kept.length;
			push("assistant", structuredClone(kept));
		});
		if (dropped > 0 && !stripReasoning)
			this.logger.warn(
				{ event: "reasoning_blocks_not_replayed", blocks: dropped },
				"the conversation before these reasoning blocks changed; they were left out",
			);
		const first = out[0];
		const last = out[out.length - 1];
		// ME-8: no prefill, and the provider requires a user turn first.
		if (first?.role !== "user" || last?.role !== "user")
			throw new LlmUnusableResponse("request_shape");
		return { params: out };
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
		let built = this.body(request, false);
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
			built = this.body(request, true);
			events = await this.create(built.body, signal);
		}
		const { prefix } = built;
		const reader = new ResponseReader();
		for await (const event of events) {
			for (const out of reader.read(event)) yield out;
			if (reader.finished) break;
		}
		// The SDK ends the iteration quietly on abort; surface it.
		if (signal.aborted) throw abortedError(signal);
		if (!reader.finished) throw new LlmUnusableResponse("stream_incomplete");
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
					} satisfies CapturedContent,
				}
			: undefined;
		for (const held of reader.held) yield held;
		yield {
			type: "done",
			usage,
			...(content === undefined ? {} : { content }),
		};
	}
}

/**
 * Reads one streamed response. Pure bookkeeping: yields live text, holds everything from the
 * first tool block on, and throws LlmUnusableResponse on any shape it must not act on.
 */
class ResponseReader {
	readonly held: LlmEvent[] = [];
	finished = false;
	hasToolCall = false;
	servedByFallback = false;
	servedModel: string | undefined;
	private holding = false;
	private readonly blocks = new Map<number, Block & { open: boolean }>();
	private readonly order: number[] = [];
	private toolSeen = false;
	private stop: unknown;
	private stopSeen = false;
	private stopDetails: unknown;
	private readonly totals: Usage = { input_tokens: 0, output_tokens: 0 };
	private iterationTotals: Usage | undefined;

	*read(raw: unknown): Generator<LlmEvent> {
		const event = asRecord(raw);
		switch (event.type) {
			case "message_start": {
				const message = asRecord(event.message);
				if (typeof message.model === "string") this.servedModel = message.model;
				this.applyUsage(asRecord(message.usage));
				return;
			}
			case "content_block_start":
				yield* this.start(event);
				return;
			case "content_block_delta":
				yield* this.delta(event);
				return;
			case "content_block_stop": {
				this.blockStop(event);
				return;
			}
			case "message_delta": {
				const delta = asRecord(event.delta);
				this.stopSeen = true;
				this.stop = delta.stop_reason;
				this.stopDetails = delta.stop_details;
				const usage = asRecord(event.usage);
				this.applyUsage(usage);
				this.applyIterations(usage.iterations);
				return;
			}
			case "message_stop":
				this.end();
				return;
			default:
				return; // ping and event types this adapter does not use
		}
	}

	private *start(event: Block): Generator<LlmEvent> {
		const index = event.index;
		if (typeof index !== "number")
			throw new LlmUnusableResponse("stream_incomplete");
		const block = asRecord(event.content_block);
		const type = block.type;
		if (type === "tool_use") {
			if (typeof block.name !== "string")
				throw new LlmUnusableResponse("tool_name_not_string");
			if (typeof block.id !== "string")
				throw new LlmUnusableResponse("tool_id_not_string");
			this.toolSeen = true;
			this.holding = true;
			this.open(index, { type, id: block.id, name: block.name, json: "" });
			return;
		}
		if (type === "fallback") {
			// The declined model's tool calls are not part of the conversation (the reference's
			// echo rule omits them); one may already be held, so the response is not used.
			if (this.toolSeen)
				throw new LlmUnusableResponse("fallback_after_tool_call");
			this.servedByFallback = true;
			const to = asRecord(block.to);
			if (typeof to.model === "string") this.servedModel ??= to.model;
			this.open(index, {
				type,
				from: block.from,
				to: block.to,
				trigger: block.trigger,
			});
			return;
		}
		if (type === "thinking") {
			this.open(index, {
				type,
				thinking: typeof block.thinking === "string" ? block.thinking : "",
				signature: typeof block.signature === "string" ? block.signature : "",
			});
			return;
		}
		if (type === "redacted_thinking") {
			this.open(index, { type, data: block.data });
			return;
		}
		if (type === "text") {
			this.open(index, { type, text: "" });
			const text = typeof block.text === "string" ? block.text : "";
			if (text !== "") yield* this.text(index, text);
			return;
		}
		// A block type this adapter does not know: never echoed, never acted on.
		this.open(index, { type: "unknown" });
	}

	private *delta(event: Block): Generator<LlmEvent> {
		const index = event.index;
		const delta = asRecord(event.delta);
		const block =
			typeof index === "number" ? this.blocks.get(index) : undefined;
		if (delta.type === "input_json_delta") {
			if (block === undefined || block.type !== "tool_use" || !block.open)
				throw new LlmUnusableResponse("tool_block_unknown");
			if (typeof delta.partial_json !== "string")
				throw new LlmUnusableResponse("tool_input_unparseable");
			block.json = `${String(block.json)}${delta.partial_json}`;
			return;
		}
		if (block === undefined || typeof index !== "number")
			throw new LlmUnusableResponse("stream_incomplete");
		if (delta.type === "text_delta" && block.type === "text") {
			if (typeof delta.text === "string" && delta.text !== "")
				yield* this.text(index, delta.text);
		} else if (delta.type === "thinking_delta" && block.type === "thinking") {
			if (typeof delta.thinking === "string")
				block.thinking = `${String(block.thinking)}${delta.thinking}`;
		} else if (delta.type === "signature_delta" && block.type === "thinking") {
			// A signature arrives whole: assigned, never appended.
			if (typeof delta.signature === "string")
				block.signature = delta.signature;
		}
	}

	private *text(index: number, text: string): Generator<LlmEvent> {
		const block = this.blocks.get(index);
		if (block !== undefined) block.text = `${String(block.text)}${text}`;
		const event: LlmEvent = { type: "text_delta", text };
		if (this.holding) this.held.push(event);
		else yield event;
	}

	private blockStop(event: Block): void {
		const index = event.index;
		const block =
			typeof index === "number" ? this.blocks.get(index) : undefined;
		if (block === undefined) return;
		block.open = false;
		if (block.type !== "tool_use") return;
		const json = String(block.json);
		let input: unknown;
		if (json === "") input = {};
		else {
			try {
				input = JSON.parse(json) as unknown;
			} catch {
				throw new LlmUnusableResponse("tool_input_unparseable");
			}
		}
		if (input === null || typeof input !== "object" || Array.isArray(input))
			throw new LlmUnusableResponse("tool_input_not_object");
		block.input = input;
		this.hasToolCall = true;
		this.held.push({
			type: "tool_call",
			id: String(block.id),
			name: String(block.name),
			arguments: input,
		});
	}

	private end(): void {
		for (const block of this.blocks.values())
			if (block.type === "tool_use" && block.open)
				throw new LlmUnusableResponse("tool_block_unterminated");
		const reason = unusableStop(this.stopSeen ? this.stop : null);
		if (reason !== undefined)
			throw new LlmUnusableResponse(
				reason,
				reason === "stop_refusal"
					? refusalCategoryOf(this.stopDetails)
					: undefined,
			);
		this.finished = true;
	}

	private open(index: number, block: Block): void {
		if (!this.blocks.has(index)) this.order.push(index);
		this.blocks.set(index, { ...block, open: true });
	}

	private applyUsage(usage: Block): void {
		if (isCount(usage.output_tokens))
			this.totals.output_tokens = usage.output_tokens;
		if (isCount(usage.input_tokens))
			this.totals.input_tokens =
				usage.input_tokens +
				(isCount(usage.cache_creation_input_tokens)
					? usage.cache_creation_input_tokens
					: 0) +
				(isCount(usage.cache_read_input_tokens)
					? usage.cache_read_input_tokens
					: 0);
	}

	/** Server-side fallbacks bill every attempt; top-level usage covers only the serving one (ME-12). */
	private applyIterations(iterations: unknown): void {
		if (!Array.isArray(iterations) || iterations.length === 0) return;
		const sum: Usage = { input_tokens: 0, output_tokens: 0 };
		for (const raw of iterations) {
			const entry = asRecord(raw);
			if (entry.type === "fallback_message") this.servedByFallback = true;
			if (!isCount(entry.input_tokens) || !isCount(entry.output_tokens)) return;
			sum.input_tokens +=
				entry.input_tokens +
				(isCount(entry.cache_creation_input_tokens)
					? entry.cache_creation_input_tokens
					: 0) +
				(isCount(entry.cache_read_input_tokens)
					? entry.cache_read_input_tokens
					: 0);
			sum.output_tokens += entry.output_tokens;
		}
		this.iterationTotals = sum;
	}

	usage(): Usage {
		return { ...(this.iterationTotals ?? this.totals) };
	}

	/**
	 * The response's content as it may be sent back: the reference's echo rule for server-side
	 * fallbacks leaves out reasoning blocks before the last fallback block and keeps the
	 * fallback block in place. Unknown block types are never echoed.
	 */
	echoBlocks(): Block[] {
		const blocks = this.order
			.map((i) => this.blocks.get(i))
			.filter((b): b is Block & { open: boolean } => b !== undefined)
			.filter((b) => b.type !== "unknown");
		const lastFallback = blocks.map((b) => b.type).lastIndexOf("fallback");
		return blocks
			.filter((b, i) => i >= lastFallback || !REASONING.has(String(b.type)))
			.map(toParam);
	}
}

function toParam(block: Block): Block {
	switch (block.type) {
		case "thinking":
			return {
				type: "thinking",
				thinking: block.thinking,
				signature: block.signature,
			};
		case "redacted_thinking":
			return { type: "redacted_thinking", data: block.data };
		case "text":
			return { type: "text", text: block.text };
		case "tool_use":
			return {
				type: "tool_use",
				id: block.id,
				name: block.name,
				input: block.input,
			};
		default:
			return {
				type: "fallback",
				from: block.from,
				to: block.to,
				trigger: block.trigger,
			};
	}
}

/** The reason a stop is not acted on, or undefined for a clean one (ME-4). */
function unusableStop(stop: unknown): UnusableReason | undefined {
	switch (stop) {
		case "end_turn":
		case "tool_use":
			return undefined;
		case "max_tokens":
			return "stop_max_tokens";
		case "refusal":
			return "stop_refusal";
		case "pause_turn":
			return "stop_pause_turn";
		case "stop_sequence":
			return "stop_sequence";
		case "model_context_window_exceeded":
			return "stop_context_window";
		case null:
		case undefined:
			return "stop_missing";
		default:
			return "stop_unknown";
	}
}

/** An assistant message as spoken: its text and its tool calls, no reasoning. */
function spokenBlocks(
	message: Extract<LlmMessage, { role: "assistant" }>,
): Block[] {
	return [
		...(message.text === "" ? [] : [{ type: "text", text: message.text }]),
		...message.tool_calls.map((call) => ({
			type: "tool_use",
			id: call.id,
			name: call.name,
			input: call.arguments ?? {},
		})),
	];
}

const BLOCK_TYPES = new Set([
	"thinking",
	"redacted_thinking",
	"text",
	"tool_use",
	"fallback",
]);

/**
 * This adapter's own captured content, when the message's provider content is exactly that and
 * its tool_use blocks are the message's tool calls, in order.
 */
function capturedOf(
	content: ProviderTurnContent | undefined,
	message: Extract<LlmMessage, { role: "assistant" }>,
): CapturedContent | undefined {
	if (content?.provider !== PROVIDER) return undefined;
	const data = asRecord(content.data);
	if (typeof data.prefix !== "string" || !Array.isArray(data.blocks))
		return undefined;
	const blocks = data.blocks as unknown[];
	if (
		!blocks.every(
			(b) =>
				b !== null &&
				typeof b === "object" &&
				BLOCK_TYPES.has(String((b as Block).type)),
		)
	)
		return undefined;
	const ids = (blocks as Block[])
		.filter((b) => b.type === "tool_use")
		.map((b) => b.id);
	const calls = message.tool_calls.map((c) => c.id);
	if (ids.length !== calls.length || ids.some((id, i) => id !== calls[i]))
		return undefined;
	return { prefix: data.prefix, blocks: blocks as Block[] };
}

function digest(
	model: string,
	system: unknown,
	tools: unknown,
	messages: unknown,
): string {
	return createHash("sha256")
		.update(JSON.stringify([model, system, tools, messages]))
		.digest("hex");
}

/**
 * A tool schema the provider's strict mode accepts, through the installed SDK's own transform:
 * constraints strict mode does not support (pattern, lengths, bounds, most array constraints)
 * move into the description, every object is closed. The registry's own validation still
 * enforces them on the server side (ME-6). A schema the transform cannot handle fails closed.
 */
function strictSchema(
	schema: Record<string, unknown>,
): Record<string, unknown> {
	try {
		return transformJSONSchema(schema) as Record<string, unknown>;
	} catch {
		throw new LlmUnusableResponse("request_shape");
	}
}

function asRecord(value: unknown): Block {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Block)
		: {};
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function abortedError(signal: AbortSignal): LlmError {
	return new LlmError("aborted", "model call aborted", {
		cause: signal.reason,
	});
}

const STATUS_DETAILS: readonly [
	new (...args: never[]) => Error,
	LlmFailureDetail,
][] = [
	[Anthropic.BadRequestError, "bad_request"],
	[Anthropic.AuthenticationError, "authentication"],
	[Anthropic.PermissionDeniedError, "permission"],
	[Anthropic.NotFoundError, "not_found"],
	[Anthropic.ContentTooLargeError, "request_too_large"],
];

/** Map any failure to an LlmError (ME-9). Fixed messages; no provider error kept as cause. */
function toLlmError(error: unknown, signal: AbortSignal): LlmError {
	if (error instanceof LlmError) return error;
	if (signal.aborted || error instanceof Anthropic.APIUserAbortError)
		return abortedError(signal);
	if (error instanceof Anthropic.APIConnectionTimeoutError)
		return new LlmError("timeout", "model call timed out", {
			detail: "timeout",
		});
	if (error instanceof Anthropic.APIConnectionError)
		return new LlmError("unavailable", "model provider connection failed", {
			detail: "connection",
		});
	for (const [type, detail] of STATUS_DETAILS)
		if (error instanceof type)
			return new LlmError(
				"invalid_response",
				`model request refused (${detail})`,
				{
					detail,
				},
			);
	if (error instanceof Anthropic.RequestTimeoutError)
		return new LlmError("timeout", "model call timed out (HTTP 408)", {
			detail: "timeout",
		});
	if (error instanceof Anthropic.RateLimitError)
		return new LlmError("rate_limit", "model provider rate limit (HTTP 429)", {
			detail: "rate_limit",
		});
	if (error instanceof Anthropic.OverloadedError)
		return new LlmError("unavailable", "model provider overloaded (HTTP 529)", {
			detail: "overloaded",
		});
	if (error instanceof Anthropic.InternalServerError)
		return new LlmError("unavailable", "model provider failure (HTTP 5xx)", {
			detail: "server_error",
		});
	if (error instanceof Anthropic.APIError) {
		if (error.status === undefined)
			return error.type === "rate_limit_error"
				? new LlmError("rate_limit", "model provider stream error event", {
						detail: "stream_error",
					})
				: new LlmError("unavailable", "model provider stream error event", {
						detail: "stream_error",
					});
		if (error.status >= 500)
			return new LlmError("unavailable", "model provider failure (HTTP 5xx)", {
				detail: "server_error",
			});
		return new LlmError(
			"invalid_response",
			"model request refused (HTTP 4xx)",
			{
				detail: "client_error",
			},
		);
	}
	if (error instanceof SyntaxError)
		return new LlmError(
			"invalid_response",
			"model provider sent malformed data",
			{
				detail: "malformed_data",
			},
		);
	return new LlmError("unavailable", "model stream failed");
}
