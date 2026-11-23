import {
	LlmError,
	type LlmEvent,
	type LlmRequest,
	type LlmToolSpec,
} from "./port.js";

/**
 * A local or self-hosted model behind an OpenAI-compatible chat completions
 * endpoint (Ollama, vLLM, llama.cpp). No temperature is sent. The server-side
 * tool schema is still checked by our registry after the model answers. The
 * API key, when there is one, is a header and is never written into an error.
 */

export interface OpenAICompatibleOptions {
	readonly baseUrl: string;
	readonly model: string;
	readonly timeoutMs: number;
	readonly apiKey?: string;
	readonly fetchImpl?: typeof fetch;
}

interface ChatMessage {
	role: string;
	content?: string;
	tool_calls?: {
		id: string;
		type: "function";
		function: { name: string; arguments: string };
	}[];
	tool_call_id?: string;
}

function toolSpec(tool: LlmToolSpec) {
	return {
		type: "function",
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.input_schema,
		},
	};
}

function messagesOf(request: LlmRequest): ChatMessage[] {
	const out: ChatMessage[] = [{ role: "system", content: request.system }];
	for (const message of request.messages) {
		if (message.role === "user") {
			out.push({ role: "user", content: message.text });
		} else if (message.role === "assistant") {
			out.push({
				role: "assistant",
				content: message.text,
				...(message.tool_calls.length === 0
					? {}
					: {
							tool_calls: message.tool_calls.map((call) => ({
								id: call.id,
								type: "function" as const,
								function: {
									name: call.name,
									arguments: JSON.stringify(call.arguments ?? {}),
								},
							})),
						}),
			});
		} else {
			out.push({
				role: "tool",
				tool_call_id: message.tool_call_id,
				content: message.content,
			});
		}
	}
	return out;
}

export class OpenAICompatibleLlmClient {
	private readonly fetchImpl: typeof fetch;

	constructor(private readonly options: OpenAICompatibleOptions) {
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async *stream(
		request: LlmRequest,
		signal: AbortSignal,
	): AsyncIterable<LlmEvent> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
		const onAbort = () => controller.abort();
		signal.addEventListener("abort", onAbort);
		let response: Response;
		try {
			response = await this.fetchImpl(endpoint(this.options.baseUrl), {
				method: "POST",
				signal: controller.signal,
				headers: headers(this.options.apiKey),
				body: JSON.stringify({
					model: this.options.model,
					messages: messagesOf(request),
					max_tokens: request.max_output_tokens,
					stream: false,
					...(request.tools.length > 0
						? { tools: request.tools.map(toolSpec) }
						: {}),
				}),
			});
		} catch {
			throw new LlmError(
				signal.aborted || controller.signal.aborted ? "timeout" : "unavailable",
				"local model request failed",
				{
					detail:
						signal.aborted || controller.signal.aborted
							? "timeout"
							: "connection",
				},
			);
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", onAbort);
		}
		if (!response.ok) {
			throw new LlmError("unavailable", "local model request failed", {
				detail: response.status === 429 ? "rate_limit" : "server_error",
			});
		}
		let body: unknown;
		try {
			body = await response.json();
		} catch {
			throw new LlmError("invalid_response", "local model request failed", {
				detail: "malformed_data",
			});
		}
		yield* eventsOf(body);
	}
}

function endpoint(baseUrl: string): string {
	const trimmed = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
	return `${trimmed}/chat/completions`;
}

function headers(apiKey: string | undefined): Record<string, string> {
	return {
		"content-type": "application/json",
		...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
	};
}

function eventsOf(body: unknown): LlmEvent[] {
	if (body === null || typeof body !== "object") {
		throw new LlmError("invalid_response", "local model request failed", {
			detail: "malformed_data",
		});
	}
	const choice = (body as { choices?: unknown }).choices;
	const first = Array.isArray(choice) ? choice[0] : undefined;
	const message =
		first !== null && typeof first === "object"
			? (first as { message?: unknown }).message
			: undefined;
	if (message === null || typeof message !== "object") {
		throw new LlmError("invalid_response", "local model request failed", {
			detail: "malformed_data",
		});
	}
	const record = message as {
		content?: unknown;
		tool_calls?: unknown;
	};
	const events: LlmEvent[] = [];
	if (typeof record.content === "string" && record.content !== "")
		events.push({ type: "text_delta", text: record.content });
	if (Array.isArray(record.tool_calls)) {
		for (const call of record.tool_calls) {
			if (call === null || typeof call !== "object") continue;
			const item = call as {
				id?: unknown;
				function?: { name?: unknown; arguments?: unknown };
			};
			if (typeof item.id !== "string" || item.function === undefined) continue;
			if (typeof item.function.name !== "string") continue;
			let args: unknown = {};
			if (typeof item.function.arguments === "string") {
				try {
					args = JSON.parse(item.function.arguments) as unknown;
				} catch {
					args = {};
				}
			}
			events.push({
				type: "tool_call",
				id: item.id,
				name: item.function.name,
				arguments: args,
			});
		}
	}
	const usage = (
		body as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } }
	).usage;
	events.push({
		type: "done",
		...(usage === undefined
			? {}
			: {
					usage: {
						input_tokens:
							typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
						output_tokens:
							typeof usage.completion_tokens === "number"
								? usage.completion_tokens
								: 0,
					},
				}),
	});
	return events;
}
