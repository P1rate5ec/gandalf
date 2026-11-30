import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import {
	LlmError,
	type LlmEvent,
	type LlmRequest,
	REASONING_ALLOWANCE_TOKENS,
} from "../../../src/adapters/llm/port.js";
import {
	blockStop,
	FakeProvider,
	frame,
	heldResponse,
	httpError,
	jsonDelta,
	messageEnd,
	messageStart,
	sseReply,
	startSse,
	textDelta,
	textStart,
	toolStart,
} from "./fake_provider.js";

const API_KEY = "sk-test-SECRET-KEY-123"; // gitleaks:allow (fake key for leak assertions)
const request: LlmRequest = {
	system: "You are the receptionist.",
	messages: [{ role: "user", text: "Hi" }],
	tools: [
		{
			name: "get_business_info",
			description: "Look up a fact",
			input_schema: {
				type: "object",
				properties: { topic: { type: "string" } },
				required: ["topic"],
			},
		},
		{
			name: "end_call",
			description: "Hang up",
			input_schema: { type: "object", properties: {} },
		},
	],
	max_output_tokens: 256,
};

let provider: FakeProvider;
beforeEach(async () => {
	provider = new FakeProvider();
	await provider.start();
});
afterEach(async () => {
	await provider.stop();
});

function client(timeoutMs = 5000): AnthropicLlmClient {
	return new AnthropicLlmClient({
		apiKey: API_KEY,
		model: "test-model",
		timeoutMs,
		baseURL: provider.baseURL,
	});
}

async function collect(
	signal = new AbortController().signal,
	c = client(),
): Promise<LlmEvent[]> {
	const out: LlmEvent[] = [];
	for await (const event of c.stream(request, signal)) out.push(event);
	return out;
}

async function failure(run: Promise<unknown>): Promise<LlmError> {
	const error = await run.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(LlmError);
	const llmError = error as LlmError;
	for (const text of [
		llmError.message,
		String(llmError.stack),
		JSON.stringify(llmError),
	]) {
		expect(text).not.toContain(API_KEY);
		expect(text).not.toContain("You are the receptionist");
	}
	return llmError;
}

describe("AnthropicLlmClient against a local fake provider", () => {
	test("plain text stream yields text_delta events then done with usage", async () => {
		provider.on(
			sseReply([
				messageStart(12),
				textStart(0),
				textDelta(0, "Hello "),
				textDelta(0, "there."),
				blockStop(0),
				...messageEnd("end_turn", 7),
			]),
		);
		expect(await collect()).toEqual([
			{ type: "text_delta", text: "Hello " },
			{ type: "text_delta", text: "there." },
			// C2: the done usage keeps the cache split (0 when the provider reports none).
			{
				type: "done",
				usage: {
					input_tokens: 12,
					output_tokens: 7,
					cache_read_tokens: 0,
					cache_write_tokens: 0,
				},
			},
		]);
	});

	test("a tool-use block streamed as partial JSON becomes one tool_call with parsed arguments", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_1", "get_business_info"),
				jsonDelta(0, ""),
				jsonDelta(0, '{"top'),
				jsonDelta(0, 'ic": "ho'),
				jsonDelta(0, 'urs"}'),
				blockStop(0),
				...messageEnd("tool_use"),
			]),
		);
		const events = await collect();
		expect(events.filter((e) => e.type === "tool_call")).toEqual([
			{
				type: "tool_call",
				id: "toolu_1",
				name: "get_business_info",
				arguments: { topic: "hours" },
			},
		]);
		expect(events.at(-1)?.type).toBe("done");
	});

	test("text followed by two tool calls keeps order", async () => {
		provider.on(
			sseReply([
				messageStart(),
				textStart(0),
				textDelta(0, "One moment."),
				blockStop(0),
				toolStart(1, "t1", "get_business_info"),
				jsonDelta(1, '{"topic":"area"}'),
				blockStop(1),
				toolStart(2, "t2", "end_call"),
				blockStop(2),
				...messageEnd("tool_use"),
			]),
		);
		const events = await collect();
		expect(events.map((e) => e.type)).toEqual([
			"text_delta",
			"tool_call",
			"tool_call",
			"done",
		]);
		expect(events[1]).toMatchObject({ id: "t1", arguments: { topic: "area" } });
		expect(events[2]).toMatchObject({
			id: "t2",
			name: "end_call",
			arguments: {},
		});
	});

	test("HTTP 429 -> rate_limit", async () => {
		provider.on(httpError(429, "rate_limit_error"));
		expect((await failure(collect())).kind).toBe("rate_limit");
	});

	test.each([500, 529])("HTTP %i -> unavailable", async (status) => {
		provider.on(
			httpError(status, status === 529 ? "overloaded_error" : "api_error"),
		);
		expect((await failure(collect())).kind).toBe("unavailable");
	});

	test("a provider that never answers -> timeout", async () => {
		// Order, not elapsed time (round 4): the response is held until the call has settled;
		// the deadline (2,000 ms) leaves the request ample time to arrive under load.
		const held = heldResponse({
			release: sseReply([messageStart(), ...messageEnd("end_turn")]),
		});
		provider.on(held.handler);
		expect((await failure(collect(undefined, client(2000)))).kind).toBe(
			"timeout",
		);
		expect(held.opened).toBe(false);
		await held.received;
		expect(await provider.connectionClosedEarly).toBe(true);
		held.open();
		expect(provider.seen).toHaveLength(1); // no SDK auto-retry
	});

	test("connection refused -> unavailable", async () => {
		const dead = new AnthropicLlmClient({
			apiKey: API_KEY,
			model: "m",
			// Round 4: a refusal is immediate; the deadline must never win under load.
			timeoutMs: 30_000,
			baseURL: "http://127.0.0.1:1",
		});
		expect((await failure(collect(undefined, dead))).kind).toBe("unavailable");
	});

	test("an error event inside the stream maps by error type", async () => {
		provider.on((_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			res.write(
				frame({
					type: "error",
					error: { type: "overloaded_error", message: "busy" },
				}),
			);
			res.end();
		});
		expect((await failure(collect())).kind).toBe("unavailable");
	});

	test("stream that ends cleanly mid-event, without message_stop -> invalid_response", async () => {
		provider.on((_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			res.write('event: content_block_delta\ndata: {"type":"content_bl');
			res.end();
		});
		expect((await failure(collect())).kind).toBe("invalid_response");
	});

	test("connection torn down mid-event -> unavailable (documented choice)", async () => {
		provider.on((_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			res.write('event: content_block_delta\ndata: {"type":"content_bl');
			setTimeout(() => res.destroy(), 20);
		});
		expect((await failure(collect())).kind).toBe("unavailable");
	});

	test("malformed tool JSON -> invalid_response", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "t1", "get_business_info"),
				jsonDelta(0, '{"topic": '),
				blockStop(0),
				...messageEnd("tool_use"),
			]),
		);
		expect((await failure(collect())).kind).toBe("invalid_response");
	});

	test("malformed SSE data -> invalid_response", async () => {
		provider.on((_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			res.write("event: content_block_delta\ndata: {nope}\n\n");
			res.end();
		});
		expect((await failure(collect())).kind).toBe("invalid_response");
	});

	test("abort mid-stream -> aborted, and the server sees the connection close", async () => {
		provider.on((_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			res.write(frame(textStart(0)));
			res.write(frame(textDelta(0, "partial")));
			// never ends
		});
		const controller = new AbortController();
		const received: LlmEvent[] = [];
		const run = (async () => {
			for await (const event of client().stream(request, controller.signal)) {
				received.push(event);
				controller.abort();
			}
		})();
		expect((await failure(run)).kind).toBe("aborted");
		expect(received).toEqual([{ type: "text_delta", text: "partial" }]);
		expect(await provider.connectionClosedEarly).toBe(true);
	});

	test("abort before the first byte -> aborted", async () => {
		// Order, not a timer (round 4): the abort comes once the request has arrived and before
		// any byte of the response; the call settles while the response is still held.
		const held = heldResponse({
			release: sseReply([messageStart(), ...messageEnd("end_turn")]),
		});
		provider.on(held.handler);
		const controller = new AbortController();
		void held.received.then(() => controller.abort());
		expect((await failure(collect(controller.signal))).kind).toBe("aborted");
		expect(held.opened).toBe(false);
		expect(await provider.connectionClosedEarly).toBe(true);
		held.open();
	});

	test("an already-aborted signal makes no request", async () => {
		const controller = new AbortController();
		controller.abort();
		expect((await failure(collect(controller.signal))).kind).toBe("aborted");
		expect(provider.seen).toHaveLength(0);
	});
});

describe("request shape", () => {
	test("sends cache_control markers, tool schemas, model and limits; the key is only in the Authorization header", async () => {
		provider.on(sseReply([messageStart(), ...messageEnd("end_turn")]));
		await collect();
		const seen = provider.seen[0];
		expect(seen).toBeDefined();
		const body = seen?.body as Record<string, unknown>;
		expect(seen?.url).toContain("/v1/messages");
		expect(body.model).toBe("test-model");
		expect(body.stream).toBe(true);
		// ME-3 supersedes max_tokens 256: the reply budget plus the reasoning allowance.
		expect(body.max_tokens).toBe(256 + REASONING_ALLOWANCE_TOKENS);
		// ME-1 / D-025 supersede `temperature` 0.2: no sampling parameter is ever sent.
		expect(Object.hasOwn(body, "temperature")).toBe(false);
		expect(body.system).toEqual([
			{
				type: "text",
				text: "You are the receptionist.",
				cache_control: { type: "ephemeral" },
			},
		]);
		const tools = body.tools as Record<string, unknown>[];
		expect(tools).toHaveLength(2);
		expect(tools[0]?.input_schema).toEqual(request.tools[0]?.input_schema);
		expect(tools[0]?.cache_control).toBeUndefined();
		expect(tools[1]?.cache_control).toEqual({ type: "ephemeral" });
		expect(seen?.bodyText).not.toContain(API_KEY);
		expect(seen?.headers.authorization).toBe(`Bearer ${API_KEY}`);
	});

	test("tool history: assistant tool_use and consecutive results merge into one user turn", async () => {
		provider.on(sseReply([messageStart(), ...messageEnd("end_turn")]));
		const c = client();
		const events: LlmEvent[] = [];
		for await (const e of c.stream(
			{
				...request,
				messages: [
					{ role: "user", text: "Hi" },
					{
						role: "assistant",
						text: "",
						tool_calls: [
							{ id: "a", name: "end_call", arguments: {} },
							{ id: "b", name: "get_business_info", arguments: { topic: "x" } },
						],
					},
					{
						role: "tool",
						tool_call_id: "a",
						name: "end_call",
						content: '{"ok":true}',
						is_error: false,
					},
					{
						role: "tool",
						tool_call_id: "b",
						name: "get_business_info",
						content: '{"status":"unknown"}',
						is_error: true,
					},
				],
			},
			new AbortController().signal,
		)) {
			events.push(e);
		}
		const messages = provider.seen[0]?.body.messages as {
			role: string;
			content: Record<string, unknown>[];
		}[];
		expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
		expect(messages[1]?.content.map((b) => b.type)).toEqual([
			"tool_use",
			"tool_use",
		]);
		expect(messages[2]?.content).toEqual([
			{
				type: "tool_result",
				tool_use_id: "a",
				content: '{"ok":true}',
				is_error: false,
			},
			{
				type: "tool_result",
				tool_use_id: "b",
				content: '{"status":"unknown"}',
				is_error: true,
			},
		]);
	});

	test("HTTP 401 (bad key) -> invalid_response without echoing the key", async () => {
		provider.on(httpError(401, "authentication_error"));
		const error = await failure(collect());
		expect(error.kind).toBe("invalid_response");
	});

	test("toJSON never exposes the key", () => {
		expect(JSON.stringify(client())).not.toContain(API_KEY);
	});
});
