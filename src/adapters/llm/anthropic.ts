/**
 * Anthropic (Claude) implementation of the LlmClient port, using the official SDK.
 *
 * NEVER RUN AGAINST THE REAL PROVIDER. No API key exists on this machine. This
 * adapter is exercised only by contract tests against a local fake provider whose
 * Server-Sent-Event frames follow the installed SDK's own stream event types
 * (tests/contract/llm/anthropic_contract.test.ts). Real-provider behaviour (model
 * ids, latency, cache hit rates, error bodies) is unverified.
 *
 * Failure mapping (kinds are the dialogue loop's retry vocabulary):
 *   caller abort ................... aborted
 *   SDK connection timeout, HTTP 408 timeout
 *   other connection failure ....... unavailable
 *   HTTP 429 ....................... rate_limit
 *   HTTP 5xx (incl. 529 overloaded)  unavailable
 *   other HTTP 4xx ................. invalid_response (our request or the key is wrong)
 *   SSE `error` event .............. rate_limit / unavailable by error type
 *   transport error mid-stream ..... unavailable
 *   stream ends without message_stop, or malformed JSON / tool input
 *                                    invalid_response
 * Messages never contain prompt text or keys; the SDK error is kept as `cause`.
 */
import Anthropic from "@anthropic-ai/sdk";
import {
	type LlmClient,
	LlmError,
	type LlmErrorKind,
	type LlmEvent,
	type LlmMessage,
	type LlmRequest,
} from "./port.js";

export interface AnthropicLlmOptions {
	apiKey: string;
	/** Model id, from configuration. */
	model: string;
	/** Time to wait for the provider to start answering. */
	timeoutMs: number;
	/** SDK-level retries. Default 0: the dialogue loop owns the single retry. */
	maxRetries?: number;
	/** Override the API origin (used by contract tests). */
	baseURL?: string;
}

type MessageParam = Anthropic.Messages.MessageParam;
type ContentBlockParam = Anthropic.Messages.ContentBlockParam;
type Usage = { input_tokens: number; output_tokens: number };

const CACHE = { type: "ephemeral" } as const;

export class AnthropicLlmClient implements LlmClient {
	/** Private class field: holds the key, invisible to util.inspect and JSON. */
	readonly #client: Anthropic;
	private readonly model: string;
	private readonly timeoutMs: number;

	constructor(options: AnthropicLlmOptions) {
		this.model = options.model;
		this.timeoutMs = options.timeoutMs;
		this.#client = new Anthropic({
			apiKey: options.apiKey,
			timeout: options.timeoutMs,
			maxRetries: options.maxRetries ?? 0,
			...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
		});
	}

	/** Never serialize the SDK client (it holds the key). */
	toJSON(): { provider: "anthropic"; model: string } {
		return { provider: "anthropic", model: this.model };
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

	private async *run(
		request: LlmRequest,
		signal: AbortSignal,
	): AsyncGenerator<LlmEvent> {
		const tools: Anthropic.Messages.Tool[] = request.tools.map(
			(tool, index, all) => ({
				name: tool.name,
				description: tool.description,
				input_schema: tool.input_schema as Anthropic.Messages.Tool.InputSchema,
				// One breakpoint on the last tool caches the whole tool list.
				...(index === all.length - 1 ? { cache_control: CACHE } : {}),
			}),
		);
		const events = await this.#client.messages.create(
			{
				model: this.model,
				max_tokens: request.max_output_tokens,
				system: [{ type: "text", text: request.system, cache_control: CACHE }],
				messages: toMessageParams(request.messages),
				...(tools.length > 0 ? { tools } : {}),
				...(request.temperature === undefined
					? {}
					: { temperature: request.temperature }),
				stream: true,
			},
			{ signal, timeout: this.timeoutMs },
		);

		const toolBlocks = new Map<
			number,
			{ id: string; name: string; json: string }
		>();
		const usage: Usage = { input_tokens: 0, output_tokens: 0 };
		let finished = false;

		for await (const event of events) {
			switch (event.type) {
				case "message_start": {
					const u = event.message.usage;
					usage.input_tokens =
						u.input_tokens +
						(u.cache_creation_input_tokens ?? 0) +
						(u.cache_read_input_tokens ?? 0);
					usage.output_tokens = u.output_tokens;
					break;
				}
				case "content_block_start":
					if (event.content_block.type === "tool_use") {
						toolBlocks.set(event.index, {
							id: event.content_block.id,
							name: event.content_block.name,
							json: "",
						});
					}
					break;
				case "content_block_delta": {
					const delta = event.delta;
					if (delta.type === "text_delta") {
						if (delta.text !== "")
							yield { type: "text_delta", text: delta.text };
					} else if (delta.type === "input_json_delta") {
						const block = toolBlocks.get(event.index);
						if (block === undefined)
							throw invalid("tool input delta for an unknown block");
						block.json += delta.partial_json;
					}
					break;
				}
				case "content_block_stop": {
					const block = toolBlocks.get(event.index);
					if (block !== undefined) {
						toolBlocks.delete(event.index);
						yield {
							type: "tool_call",
							id: block.id,
							name: block.name,
							arguments: parseToolInput(block.json),
						};
					}
					break;
				}
				case "message_delta":
					usage.output_tokens = event.usage.output_tokens;
					if (event.usage.input_tokens !== null) {
						usage.input_tokens =
							event.usage.input_tokens +
							(event.usage.cache_creation_input_tokens ?? 0) +
							(event.usage.cache_read_input_tokens ?? 0);
					}
					break;
				case "message_stop":
					finished = true;
					yield { type: "done", usage: { ...usage } };
					break;
			}
		}
		// The SDK ends the iteration quietly on abort; surface it.
		if (signal.aborted) throw abortedError(signal);
		if (!finished) throw invalid("stream ended before message_stop");
	}
}

function toMessageParams(messages: readonly LlmMessage[]): MessageParam[] {
	const out: MessageParam[] = [];
	const push = (role: "user" | "assistant", block: ContentBlockParam): void => {
		const last = out[out.length - 1];
		if (
			last !== undefined &&
			last.role === role &&
			Array.isArray(last.content)
		) {
			last.content.push(block);
		} else {
			out.push({ role, content: [block] });
		}
	};
	for (const message of messages) {
		if (message.role === "user") {
			push("user", { type: "text", text: message.text });
		} else if (message.role === "tool") {
			push("user", {
				type: "tool_result",
				tool_use_id: message.tool_call_id,
				content: message.content,
				is_error: message.is_error,
			});
		} else {
			if (message.text !== "")
				push("assistant", { type: "text", text: message.text });
			for (const call of message.tool_calls) {
				push("assistant", {
					type: "tool_use",
					id: call.id,
					name: call.name,
					input: call.arguments ?? {},
				});
			}
		}
	}
	return out;
}

function parseToolInput(json: string): unknown {
	if (json.trim() === "") return {};
	try {
		return JSON.parse(json) as unknown;
	} catch (cause) {
		throw new LlmError(
			"invalid_response",
			"tool call arguments were not valid JSON",
			{ cause },
		);
	}
}

function invalid(message: string): LlmError {
	return new LlmError("invalid_response", message);
}

function abortedError(signal: AbortSignal): LlmError {
	return new LlmError("aborted", "model call aborted", {
		cause: signal.reason,
	});
}

function kindForStatus(status: number): LlmErrorKind {
	if (status === 408) return "timeout";
	if (status === 429) return "rate_limit";
	if (status >= 500) return "unavailable";
	return "invalid_response";
}

function kindForErrorType(type: string | null): LlmErrorKind {
	if (type === "rate_limit_error") return "rate_limit";
	return "unavailable"; // overloaded_error, api_error, anything unrecognized mid-stream
}

/** Map any failure to an LlmError. Messages are fixed text: no prompt, no key, no provider body. */
function toLlmError(error: unknown, signal: AbortSignal): LlmError {
	if (error instanceof LlmError) return error;
	if (signal.aborted || error instanceof Anthropic.APIUserAbortError) {
		return new LlmError("aborted", "model call aborted", { cause: error });
	}
	if (error instanceof Anthropic.APIConnectionTimeoutError) {
		return new LlmError("timeout", "model call timed out", { cause: error });
	}
	if (error instanceof Anthropic.APIConnectionError) {
		return new LlmError("unavailable", "model provider connection failed", {
			cause: error,
		});
	}
	if (error instanceof Anthropic.APIError) {
		const kind =
			error.status === undefined
				? kindForErrorType(error.type)
				: kindForStatus(error.status);
		const where =
			error.status === undefined
				? "stream error event"
				: `HTTP ${error.status}`;
		return new LlmError(kind, `model provider failure (${where})`, {
			cause: error,
		});
	}
	if (error instanceof SyntaxError) {
		return new LlmError(
			"invalid_response",
			"model provider sent malformed data",
			{ cause: error },
		);
	}
	return new LlmError("unavailable", "model stream failed", { cause: error });
}
