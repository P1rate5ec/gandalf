/**
 * Model-edge task (ME-1 to ME-10, ME-12): the receptionist's model adapter builds a request
 * each supported model accepts according to the provider's current reference, acts only on a
 * clean stop, refuses malformed tool blocks, passes reasoning blocks back unchanged within a
 * turn and never replays one whose conversation prefix changed. Proven against a local fake
 * provider only: nothing here has met the real API.
 *
 * Reference (claude-api skill, bundled copy 2.1.325): shared/model-migration.md (Claude Opus
 * 5.5, Sonnet 5.5, Haiku 5.5; Fable 5.1 breaking change 3), shared/api-version-migration.md
 * (2026-10-21 change 1), shared/tool-use-concepts.md (tool choice, structured outputs),
 * shared/error-codes.md, typescript/claude-api/README.md (stop reasons, fallbacks).
 */
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import {
	LlmError,
	type LlmEvent,
	type LlmMessage,
	type LlmRequest,
	LlmUnusableResponse,
	type ModelEffort,
	REASONING_ALLOWANCE_TOKENS,
} from "../../../src/adapters/llm/port.js";
import {
	blockStop,
	FakeProvider,
	fallbackStart,
	frame,
	httpErrorSaying,
	jsonDelta,
	messageEnd,
	messageEndWith,
	messageStart,
	messageStartFrom,
	redactedThinkingStart,
	signatureDelta,
	sseReply,
	startSse,
	textDelta,
	textStart,
	thinkingDelta,
	thinkingStart,
	toolStart,
} from "./fake_provider.js";

const API_KEY = "sk-test-MODEL-EDGE-KEY-9b2c"; // gitleaks:allow (fake key for leak assertions)
const SYSTEM = "You are the receptionist. SYSTEM-MARKER-7731.";
const SAMPLING = ["temperature", "top_p", "top_k"];
const KNOWN = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

const baseRequest: LlmRequest = {
	system: SYSTEM,
	messages: [{ role: "user", text: "Hi" }],
	tools: [
		{
			name: "get_business_info",
			description: "Look up a fact",
			input_schema: {
				type: "object",
				properties: {
					topic: { type: "string", pattern: "^[a-z]+$", maxLength: 64 },
				},
				required: ["topic"],
				additionalProperties: false,
			},
		},
		{
			name: "save_caller_details",
			description: "Save details",
			input_schema: {
				type: "object",
				properties: {
					full_name: { type: "string", minLength: 1, maxLength: 200 },
					quantity: { type: "integer", minimum: 1, maximum: 100 },
					tags: {
						type: "array",
						maxItems: 10,
						items: { type: "string", maxLength: 50 },
					},
				},
				additionalProperties: false,
			},
		},
	],
	max_output_tokens: 400,
};

interface Warned {
	obj: Record<string, unknown>;
	msg: string;
}

let provider: FakeProvider;
let warnings: Warned[];
beforeEach(async () => {
	provider = new FakeProvider();
	warnings = [];
	await provider.start();
});
afterEach(async () => {
	await provider.stop();
});

function client(
	model = "claude-opus-5-5",
	extra: {
		effort?: ModelEffort;
		refusalFallbacks?: boolean;
		timeoutMs?: number;
	} = {},
): AnthropicLlmClient {
	return new AnthropicLlmClient({
		apiKey: API_KEY,
		model,
		timeoutMs: extra.timeoutMs ?? 5000,
		baseURL: provider.baseURL,
		...(extra.effort === undefined ? {} : { effort: extra.effort }),
		...(extra.refusalFallbacks === undefined
			? {}
			: { refusalFallbacks: extra.refusalFallbacks }),
		logger: { warn: (obj, msg) => warnings.push({ obj, msg }) },
	});
}

async function collect(
	c: AnthropicLlmClient,
	request: LlmRequest = baseRequest,
): Promise<LlmEvent[]> {
	const out: LlmEvent[] = [];
	for await (const event of c.stream(request, new AbortController().signal))
		out.push(event);
	return out;
}

/** Runs a stream that must fail; returns the error and every event delivered before it. */
async function failing(
	c: AnthropicLlmClient,
	request: LlmRequest = baseRequest,
): Promise<{ error: LlmError; events: LlmEvent[] }> {
	const events: LlmEvent[] = [];
	let caught: unknown;
	try {
		for await (const event of c.stream(request, new AbortController().signal))
			events.push(event);
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(LlmError);
	return { error: caught as LlmError, events };
}

const ok = () => sseReply([messageStart(), ...messageEnd("end_turn")]);
const body = (i = 0) => provider.seen[i]?.body as Record<string, unknown>;

/** Every key anywhere in a JSON value. */
function allKeys(value: unknown, into: Set<string> = new Set()): Set<string> {
	if (Array.isArray(value)) for (const v of value) allKeys(v, into);
	else if (value !== null && typeof value === "object")
		for (const [k, v] of Object.entries(value)) {
			into.add(k);
			allKeys(v, into);
		}
	return into;
}

describe("ME-1 no sampling parameter is ever sent", () => {
	test.each([...KNOWN, "test-model"])(
		"model %s: the body carries no temperature, top_p or top_k",
		async (model) => {
			provider.on(ok());
			await collect(client(model));
			for (const key of SAMPLING)
				expect(Object.hasOwn(body(), key)).toBe(false);
		},
	);

	test("a sampling field smuggled onto the request at run time is not forwarded", async () => {
		provider.on(ok());
		const smuggled = {
			...baseRequest,
			temperature: 0.3,
			top_p: 0.9,
			top_k: 5,
		} as unknown as LlmRequest;
		await collect(client(), smuggled);
		for (const key of SAMPLING) expect(allKeys(body()).has(key)).toBe(false);
	});

	test("the port has no sampling field", () => {
		const request: LlmRequest = {
			...baseRequest,
			// @ts-expect-error ME-1: LlmRequest has no temperature
			temperature: 0.3,
		};
		expect(request).toBeDefined();
	});
});

describe("ME-2 thinking and effort set on purpose, per model (table)", () => {
	const table: {
		model: string;
		thinking: unknown;
		effort: string | undefined;
		fallbacks: unknown;
		beta: boolean;
		strict: boolean;
	}[] = [
		{
			model: "claude-opus-5-5",
			thinking: { type: "adaptive" },
			effort: "low",
			fallbacks: "default",
			beta: true,
			strict: true,
		},
		{
			model: "claude-sonnet-5-5",
			thinking: { type: "adaptive" },
			effort: "low",
			fallbacks: "default",
			beta: true,
			strict: true,
		},
		{
			model: "claude-haiku-5-5",
			thinking: { type: "adaptive" },
			effort: "low",
			fallbacks: undefined,
			beta: false,
			strict: true,
		},
		{
			model: "test-model",
			thinking: undefined,
			effort: undefined,
			fallbacks: undefined,
			beta: false,
			strict: false,
		},
	];

	test.each(table)(
		"$model gets the shape the reference says it accepts",
		async (row) => {
			provider.on(ok());
			await collect(client(row.model));
			const b = body();
			const seen = provider.seen[0];
			expect(b.model).toBe(row.model);
			expect(b.thinking).toEqual(row.thinking);
			expect(
				(b.output_config as { effort?: unknown } | undefined)?.effort,
			).toBe(row.effort);
			expect(b.fallbacks).toEqual(row.fallbacks);
			const betaHeader = String(seen?.headers["anthropic-beta"] ?? "");
			expect(betaHeader.includes("server-side-fallback-2026-07-01")).toBe(
				row.beta,
			);
			// Never a field the reference documents as refused on a current model.
			expect(allKeys(b).has("budget_tokens")).toBe(false);
			expect(Object.hasOwn(b, "tool_choice")).toBe(false);
			const type = (b.thinking as { type?: unknown } | undefined)?.type;
			expect(["disabled", "enabled", "between_tools"]).not.toContain(type);
			for (const tool of b.tools as Record<string, unknown>[])
				expect(tool.strict === true).toBe(row.strict);
		},
	);

	test("an unknown model gets the conservative shape and one warning naming it, never the key", async () => {
		provider.on(ok());
		const c = client("test-model");
		await collect(c);
		await collect(c);
		const b = body();
		for (const key of [
			"thinking",
			"output_config",
			"fallbacks",
			"tool_choice",
			...SAMPLING,
		])
			expect(Object.hasOwn(b, key)).toBe(false);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.obj).toMatchObject({
			event: "model_unknown_conservative_request",
			model: "test-model",
		});
		expect(JSON.stringify(warnings)).not.toContain(API_KEY);
	});

	test("a known model logs no warning", async () => {
		provider.on(ok());
		await collect(client("claude-haiku-5-5"));
		expect(warnings).toEqual([]);
	});

	test.each(["medium", "high"] as const)(
		"the configured effort %s is sent",
		async (effort) => {
			provider.on(ok());
			await collect(client("claude-sonnet-5-5", { effort }));
			expect(body().output_config).toEqual({ effort });
		},
	);

	test("the effort default is low", () => {
		expect(client("claude-opus-5-5").toJSON()).toMatchObject({
			effort: "low",
		});
	});
});

describe("ME-3 max_tokens is sized for thinking plus the reply", () => {
	test.each([...KNOWN, "test-model"])(
		"model %s: max_tokens is the reply budget plus the reasoning allowance",
		async (model) => {
			provider.on(ok());
			await collect(client(model));
			expect(body().max_tokens).toBe(400 + REASONING_ALLOWANCE_TOKENS);
			expect(REASONING_ALLOWANCE_TOKENS).toBeGreaterThanOrEqual(1024);
		},
	);
});

describe("ME-4 only a clean stop is acted on", () => {
	const unclean: [unknown, string][] = [
		["max_tokens", "stop_max_tokens"],
		["refusal", "stop_refusal"],
		["pause_turn", "stop_pause_turn"],
		["stop_sequence", "stop_sequence"],
		["model_context_window_exceeded", "stop_context_window"],
		["compaction", "stop_unknown"],
		["something_new", "stop_unknown"],
		[null, "stop_missing"],
		[42, "stop_unknown"],
	];

	test.each(unclean)(
		"stop %j with a complete tool block: unusable (%s), and no tool call is delivered",
		async (stop, reason) => {
			provider.on(
				sseReply([
					messageStart(),
					textStart(0),
					textDelta(0, "One moment."),
					blockStop(0),
					toolStart(1, "toolu_1", "get_business_info"),
					jsonDelta(1, '{"topic":"hours"}'),
					blockStop(1),
					...messageEndWith({ stop_reason: stop }),
				]),
			);
			const { error, events } = await failing(client());
			expect(error).toBeInstanceOf(LlmUnusableResponse);
			expect(error.kind).toBe("invalid_response");
			expect((error as LlmUnusableResponse).reason).toBe(reason);
			expect(events.some((e) => e.type === "tool_call")).toBe(false);
			expect(events.some((e) => e.type === "done")).toBe(false);
		},
	);

	test("no message_delta at all: unusable (stop_missing)", async () => {
		provider.on(
			sseReply([
				messageStart(),
				textStart(0),
				textDelta(0, "Hi."),
				blockStop(0),
				{ type: "message_stop" },
			]),
		);
		const { error } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe("stop_missing");
	});

	test.each(["end_turn", "tool_use"])(
		"stop %s is clean: the tool call and done are delivered in order",
		async (stop) => {
			provider.on(
				sseReply([
					messageStart(),
					toolStart(0, "toolu_1", "get_business_info"),
					jsonDelta(0, '{"topic":"hours"}'),
					blockStop(0),
					textStart(1),
					textDelta(1, "After."),
					blockStop(1),
					...messageEnd(stop),
				]),
			);
			const events = await collect(client());
			expect(events.map((e) => e.type)).toEqual([
				"tool_call",
				"text_delta",
				"done",
			]);
		},
	);

	test("a refusal records its category only: no explanation, no content, in the error", async () => {
		const explanation = "EXPLANATION-SECRET-4410 about the caller";
		provider.on(
			sseReply([
				messageStart(),
				textStart(0),
				textDelta(0, "PARTIAL-CONTENT-2291 "),
				blockStop(0),
				...messageEndWith({
					stop_reason: "refusal",
					stop_details: { type: "refusal", category: "cyber", explanation },
				}),
			]),
		);
		const { error } = await failing(client());
		const unusable = error as LlmUnusableResponse;
		expect(unusable.reason).toBe("stop_refusal");
		expect(unusable.refusal_category).toBe("cyber");
		for (const text of [
			unusable.message,
			String(unusable.stack),
			JSON.stringify(unusable),
			inspect(unusable, { depth: null, showHidden: true }),
		]) {
			expect(text).not.toContain("EXPLANATION-SECRET-4410");
			expect(text).not.toContain("PARTIAL-CONTENT-2291");
		}
	});

	test.each([
		[{ category: "bio" }, "bio"],
		[{ category: "general_harms" }, "general_harms"],
		[{ category: null }, null],
		[{ category: "a brand new category, with text" }, "other"],
		[{ category: 7 }, "other"],
		[null, null],
	])("refusal stop details %j give category %j", async (details, category) => {
		provider.on(
			sseReply([
				messageStart(),
				...messageEndWith({
					stop_reason: "refusal",
					stop_details: details,
				}),
			]),
		);
		const { error } = await failing(client());
		expect((error as LlmUnusableResponse).refusal_category).toBe(category);
	});
});

describe("ME-5 a tool block that is not well formed is an unusable response", () => {
	const toolStartWith = (index: number, block: Record<string, unknown>) => ({
		type: "content_block_start",
		index,
		content_block: { type: "tool_use", input: {}, ...block },
	});

	test.each([
		["a number", 42],
		["null", null],
		["an object", { evil: true }],
		["missing", undefined],
	])(
		"a tool name that is %s: tool_name_not_string, nothing delivered",
		async (_label, name) => {
			provider.on(
				sseReply([
					messageStart(),
					toolStartWith(0, { id: "toolu_1", name }),
					jsonDelta(0, "{}"),
					blockStop(0),
					...messageEnd("tool_use"),
				]),
			);
			const { error, events } = await failing(client());
			expect((error as LlmUnusableResponse).reason).toBe(
				"tool_name_not_string",
			);
			expect(events).toEqual([]);
		},
	);

	test("a tool id that is not a string: tool_id_not_string", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStartWith(0, { id: 9, name: "end_call" }),
				blockStop(0),
				...messageEnd("tool_use"),
			]),
		);
		const { error } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe("tool_id_not_string");
	});

	test.each([
		["an array", "[1,2]"],
		["a string", '"hours"'],
		["a number", "5"],
		["null", "null"],
	])("tool input that is %s: tool_input_not_object", async (_label, json) => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_1", "get_business_info"),
				jsonDelta(0, json),
				blockStop(0),
				...messageEnd("tool_use"),
			]),
		);
		const { error } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe("tool_input_not_object");
	});

	test("an unparseable tool input: tool_input_unparseable", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_1", "get_business_info"),
				jsonDelta(0, '{"topic": '),
				blockStop(0),
				...messageEnd("tool_use"),
			]),
		);
		const { error } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe(
			"tool_input_unparseable",
		);
	});

	test("an unterminated tool block followed by a clean stop: tool_block_unterminated, no tool call", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_1", "get_business_info"),
				jsonDelta(0, '{"topic":"hours"}'),
				...messageEnd("tool_use"),
			]),
		);
		const { error, events } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe(
			"tool_block_unterminated",
		);
		expect(events.some((e) => e.type === "tool_call")).toBe(false);
	});

	test("tool input for a block that never opened: tool_block_unknown", async () => {
		provider.on(
			sseReply([
				messageStart(),
				jsonDelta(3, '{"topic":"hours"}'),
				...messageEnd("tool_use"),
			]),
		);
		const { error } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe("tool_block_unknown");
	});

	test("a stream that stops before message_stop: stream_incomplete", async () => {
		provider.on((_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			res.write(frame(textStart(0)));
			res.end();
		});
		const { error } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe("stream_incomplete");
	});
});

describe("ME-6 every tool sent to a supported model is strict", () => {
	test("strict and closed; the keywords strict schemas do not support move into the description (the SDK's own transform); the caller's specs are not changed", async () => {
		provider.on(ok());
		const before = structuredClone(baseRequest.tools);
		await collect(client("claude-opus-5-5"));
		const tools = body().tools as Record<string, unknown>[];
		expect(tools.map((t) => t.strict)).toEqual([true, true]);
		expect(tools[0]?.input_schema).toEqual({
			type: "object",
			properties: {
				topic: {
					type: "string",
					description: '{pattern: "^[a-z]+$", maxLength: 64}',
				},
			},
			required: ["topic"],
			additionalProperties: false,
		});
		expect(tools[1]?.input_schema).toEqual({
			type: "object",
			properties: {
				full_name: {
					type: "string",
					description: "{minLength: 1, maxLength: 200}",
				},
				quantity: {
					type: "integer",
					description: "{minimum: 1, maximum: 100}",
				},
				tags: {
					type: "array",
					items: { type: "string", description: "{maxLength: 50}" },
					description: "{maxItems: 10}",
				},
			},
			additionalProperties: false,
		});
		expect(baseRequest.tools).toEqual(before);
	});

	test("a tool schema the transform cannot make strict fails closed before anything is sent", async () => {
		provider.on(ok());
		const { error } = await failing(client("claude-opus-5-5"), {
			...baseRequest,
			tools: [
				{ name: "untyped", description: "x", input_schema: { properties: {} } },
			],
		});
		expect((error as LlmUnusableResponse).reason).toBe("request_shape");
		expect(provider.seen).toHaveLength(0);
	});
});

/** A response that thinks, speaks a preamble and calls a tool. */
const thinkingToolResponse = () =>
	sseReply([
		messageStart(),
		thinkingStart(0),
		thinkingDelta(0, ""),
		signatureDelta(0, "SIG-ONE"),
		blockStop(0),
		textStart(1),
		textDelta(1, "Let me check "),
		textDelta(1, "that."),
		blockStop(1),
		redactedThinkingStart(2, "REDACTED-DATA"),
		blockStop(2),
		toolStart(3, "toolu_1", "get_business_info"),
		jsonDelta(3, '{"topic":"hours"}'),
		blockStop(3),
		...messageEnd("tool_use"),
	]);

const RAW_CONTENT = [
	{ type: "thinking", thinking: "", signature: "SIG-ONE" },
	{ type: "text", text: "Let me check that." },
	{ type: "redacted_thinking", data: "REDACTED-DATA" },
	{
		type: "tool_use",
		id: "toolu_1",
		name: "get_business_info",
		input: { topic: "hours" },
	},
];

/**
 * Round one of a turn. `spoken` is the text the dialogue loop emitted and recorded. MR-4 (review
 * round 1) superseded the fixture's old "" (K-03 having dropped the preamble): content whose text
 * the caller did not hear is now stale and goes back as spoken, so the in-turn replay tests use
 * the heard text; the cross-turn test, which asserts the spoken form, passes "".
 */
async function firstRound(
	model = "claude-opus-5-5",
	spoken = "Let me check that.",
): Promise<{
	c: AnthropicLlmClient;
	assistant: LlmMessage;
}> {
	provider.on(thinkingToolResponse());
	const c = client(model);
	const events = await collect(c);
	const done = events.at(-1);
	expect(done?.type).toBe("done");
	const content = done?.type === "done" ? done.content : undefined;
	expect(content).toBeDefined();
	return {
		c,
		// The dialogue loop stores what was spoken, plus the content.
		assistant: {
			role: "assistant",
			text: spoken,
			tool_calls: [
				{
					id: "toolu_1",
					name: "get_business_info",
					arguments: { topic: "hours" },
				},
			],
			...(content === undefined ? {} : { provider_content: content }),
		},
	};
}

const toolResult: LlmMessage = {
	role: "tool",
	tool_call_id: "toolu_1",
	name: "get_business_info",
	content: '{"status":"ok"}',
	is_error: false,
};

describe("ME-7 reasoning blocks inside a turn, and across turns", () => {
	test("inside the turn's tool loop the assistant content goes back unchanged, reasoning blocks included, in order", async () => {
		const { c, assistant } = await firstRound();
		provider.on(ok());
		await collect(c, {
			...baseRequest,
			messages: [{ role: "user", text: "Hi" }, assistant, toolResult],
		});
		const messages = body(1).messages as {
			role: string;
			content: unknown[];
		}[];
		expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
		expect(messages[1]?.content).toEqual(RAW_CONTENT);
		expect(warnings).toEqual([]);
	});

	test("on the next caller turn the earlier turn is sent as spoken, with no reasoning block anywhere", async () => {
		const { c, assistant } = await firstRound("claude-opus-5-5", "");
		provider.on(ok());
		await collect(c, {
			...baseRequest,
			messages: [
				{ role: "user", text: "Hi" },
				assistant,
				toolResult,
				{ role: "assistant", text: "We open at nine.", tool_calls: [] },
				{ role: "user", text: "Thanks, and on Sunday?" },
			],
		});
		const messages = body(1).messages as {
			role: string;
			content: { type: string }[];
		}[];
		const types = messages.flatMap((m) => m.content.map((b) => b.type));
		expect(types).not.toContain("thinking");
		expect(types).not.toContain("redacted_thinking");
		expect(messages[1]?.content).toEqual([
			{
				type: "tool_use",
				id: "toolu_1",
				name: "get_business_info",
				input: { topic: "hours" },
			},
		]);
	});

	test("a prefix edited after the block was produced: the block and every later one are not sent, and a warning says so", async () => {
		const { c, assistant } = await firstRound();
		// A second in-turn round, captured against the original prefix.
		provider.on(
			sseReply([
				messageStart(),
				thinkingStart(0),
				signatureDelta(0, "SIG-TWO"),
				blockStop(0),
				toolStart(1, "toolu_2", "get_business_info"),
				jsonDelta(1, '{"topic":"area"}'),
				blockStop(1),
				...messageEnd("tool_use"),
			]),
		);
		const second = await collect(c, {
			...baseRequest,
			messages: [{ role: "user", text: "Hi" }, assistant, toolResult],
		});
		const done = second.at(-1);
		const assistant2: LlmMessage = {
			role: "assistant",
			text: "",
			tool_calls: [
				{
					id: "toolu_2",
					name: "get_business_info",
					arguments: { topic: "area" },
				},
			],
			...(done?.type === "done" && done.content !== undefined
				? { provider_content: done.content }
				: {}),
		};
		provider.on(ok());
		// The first round's tool result is rewritten after round two was produced.
		await collect(c, {
			...baseRequest,
			messages: [
				{ role: "user", text: "Hi" },
				assistant,
				{ ...toolResult, content: '{"status":"ok","heard_in_full":false}' },
				assistant2,
				{ ...toolResult, tool_call_id: "toolu_2" },
			],
		});
		const messages = body(2).messages as {
			role: string;
			content: { type: string; signature?: string }[];
		}[];
		// Round one's prefix is unchanged: its blocks stay. Round two's prefix changed: none of its.
		expect(messages[1]?.content.map((b) => b.type)).toEqual([
			"thinking",
			"text",
			"redacted_thinking",
			"tool_use",
		]);
		expect(messages[3]?.content.map((b) => b.type)).toEqual(["tool_use"]);
		expect(JSON.stringify(messages)).not.toContain("SIG-TWO");
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.obj).toMatchObject({
			event: "reasoning_blocks_not_replayed",
			blocks: 1,
		});
	});

	test("a system prompt changed mid-turn: no block of the turn is replayed", async () => {
		const { c, assistant } = await firstRound();
		provider.on(ok());
		await collect(c, {
			...baseRequest,
			system: `${SYSTEM} changed`,
			messages: [{ role: "user", text: "Hi" }, assistant, toolResult],
		});
		const messages = body(1).messages as { content: { type: string }[] }[];
		expect(messages[1]?.content.map((b) => b.type)).toEqual([
			"text",
			"tool_use",
		]);
	});

	test("backstop: a 400 on a request carrying reasoning blocks is resent once without any of them, text and tool calls kept", async () => {
		const { c, assistant } = await firstRound();
		let calls = 0;
		provider.on((req, res, raw) => {
			calls += 1;
			if (calls === 1)
				httpErrorSaying(
					400,
					"invalid_request_error",
					"bound to a different conversation",
				)(req, res, raw);
			else ok()(req, res, raw);
		});
		const events = await collect(c, {
			...baseRequest,
			messages: [{ role: "user", text: "Hi" }, assistant, toolResult],
		});
		expect(events.at(-1)?.type).toBe("done");
		expect(provider.seen).toHaveLength(3);
		const first = body(1).messages as { content: { type: string }[] }[];
		const resent = body(2).messages as { content: { type: string }[] }[];
		expect(first[1]?.content.map((b) => b.type)).toEqual([
			"thinking",
			"text",
			"redacted_thinking",
			"tool_use",
		]);
		expect(resent[1]?.content.map((b) => b.type)).toEqual(["text", "tool_use"]);
		expect(warnings.map((w) => w.obj)).toEqual([
			{ event: "reasoning_blocks_refused_resent_without", blocks: 2 },
		]);
	});

	test("backstop: only one resend; a second 400 is the failure (bad_request)", async () => {
		const { c, assistant } = await firstRound();
		provider.on(httpErrorSaying(400, "invalid_request_error", "no"));
		const { error } = await failing(c, {
			...baseRequest,
			messages: [{ role: "user", text: "Hi" }, assistant, toolResult],
		});
		expect([error.kind, error.detail]).toEqual([
			"invalid_response",
			"bad_request",
		]);
		expect(provider.seen).toHaveLength(3);
	});

	test("backstop: a response a fallback model served counts the reasoning blocks the request carried", async () => {
		const { c, assistant } = await firstRound();
		provider.on(
			sseReply([
				messageStartFrom("claude-opus-5"),
				fallbackStart(0, "claude-opus-5-5", "claude-opus-5"),
				blockStop(0),
				textStart(1),
				textDelta(1, "We open at nine."),
				blockStop(1),
				...messageEnd("end_turn"),
			]),
		);
		await collect(c, {
			...baseRequest,
			messages: [{ role: "user", text: "Hi" }, assistant, toolResult],
		});
		expect(warnings.map((w) => w.obj)).toEqual([
			{
				event: "model_served_by_fallback",
				requested_model: "claude-opus-5-5",
				served_model: "claude-opus-5",
				reasoning_blocks_sent: 2,
			},
		]);
	});

	test("content from another provider, or of the wrong shape, is ignored: the spoken form is sent", async () => {
		provider.on(ok());
		const c = client();
		for (const provider_content of [
			{ provider: "other", data: [{ type: "thinking", signature: "X" }] },
			{ provider: "anthropic", data: "nonsense" },
			{
				provider: "anthropic",
				data: { blocks: [{ type: "evil" }], prefix: "x" },
			},
		]) {
			await collect(c, {
				...baseRequest,
				messages: [
					{ role: "user", text: "Hi" },
					{
						role: "assistant",
						text: "",
						tool_calls: [{ id: "toolu_1", name: "end_call", arguments: {} }],
						provider_content,
					},
					{ ...toolResult, name: "end_call" },
				],
			});
		}
		for (const seen of provider.seen) {
			const messages = seen.body.messages as { content: { type: string }[] }[];
			expect(messages[1]?.content).toEqual([
				{ type: "tool_use", id: "toolu_1", name: "end_call", input: {} },
			]);
		}
	});
});

describe("ME-8 no forced tool choice and no assistant prefill", () => {
	test.each(KNOWN)("model %s: no tool_choice is ever sent", async (model) => {
		provider.on(ok());
		await collect(client(model));
		expect(Object.hasOwn(body(), "tool_choice")).toBe(false);
	});

	test.each([
		[
			"ends with an assistant turn",
			[
				{ role: "user", text: "Hi" },
				{ role: "assistant", text: "Hello", tool_calls: [] },
			],
		],
		[
			"starts with an assistant turn",
			[
				{ role: "assistant", text: "Hello", tool_calls: [] },
				{ role: "user", text: "Hi" },
			],
		],
		["is empty", []],
	] as [string, LlmMessage[]][])(
		"a request that %s is refused before anything is sent",
		async (_label, messages) => {
			provider.on(ok());
			const { error } = await failing(client(), { ...baseRequest, messages });
			expect((error as LlmUnusableResponse).reason).toBe("request_shape");
			expect(provider.seen).toHaveLength(0);
		},
	);
});

describe("ME-9 provider errors: most specific first, one request, nothing leaked", () => {
	test("the SDK's own logging is off: even with ANTHROPIC_LOG=debug no request, header or response text reaches the console", async () => {
		vi.stubEnv("ANTHROPIC_LOG", "debug");
		const lines: string[] = [];
		const spies = (["log", "debug", "info", "warn", "error"] as const).map(
			(m) =>
				vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
					lines.push(args.map((a) => inspect(a, { depth: 5 })).join(" "));
				}),
		);
		try {
			provider.on(ok());
			await collect(client());
			provider.on((_req, res) => {
				startSse(res);
				res.write(frame(messageStart()));
				res.write("event: content_block_delta\ndata: {RESPONSE-TEXT-5501}\n\n");
				res.end();
			});
			await failing(client());
		} finally {
			for (const spy of spies) spy.mockRestore();
			vi.unstubAllEnvs();
		}
		const all = lines.join("\n");
		expect(all).not.toContain("SYSTEM-MARKER-7731");
		expect(all).not.toContain(API_KEY);
		expect(all).not.toContain("RESPONSE-TEXT-5501");
	});

	const LEAK = `${SYSTEM} ${API_KEY} x-api-key`;
	test.each([
		[400, "invalid_request_error", "invalid_response", "bad_request"],
		[401, "authentication_error", "invalid_response", "authentication"],
		[403, "permission_error", "invalid_response", "permission"],
		[404, "not_found_error", "invalid_response", "not_found"],
		[413, "request_too_large", "invalid_response", "request_too_large"],
		[408, "timeout_error", "timeout", "timeout"],
		[429, "rate_limit_error", "rate_limit", "rate_limit"],
		[500, "api_error", "unavailable", "server_error"],
		[529, "overloaded_error", "unavailable", "overloaded"],
	])(
		"HTTP %i (%s) -> %s / %s, asked once, the provider's text, headers and the key never in the error",
		async (status, type, kind, detail) => {
			provider.on(httpErrorSaying(status, type, LEAK));
			const { error } = await failing(client());
			expect(error.kind).toBe(kind);
			expect(error.detail).toBe(detail);
			expect(error.cause).toBeUndefined();
			expect(provider.seen).toHaveLength(1);
			for (const text of [
				error.message,
				String(error.stack),
				JSON.stringify(error),
				inspect(error, { depth: null, showHidden: true }),
			]) {
				expect(text).not.toContain(API_KEY);
				expect(text).not.toContain("SYSTEM-MARKER-7731");
				expect(text).not.toContain("x-api-key");
			}
		},
	);

	test("an error event inside the stream -> unavailable / stream_error", async () => {
		provider.on((_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			res.write(
				frame({
					type: "error",
					error: { type: "overloaded_error", message: LEAK },
				}),
			);
			res.end();
		});
		const { error } = await failing(client());
		expect(error.kind).toBe("unavailable");
		expect(error.detail).toBe("stream_error");
		expect(inspect(error, { depth: null })).not.toContain("SYSTEM-MARKER-7731");
	});

	test("a rate-limit event inside the stream -> rate_limit", async () => {
		provider.on((_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			res.write(
				frame({
					type: "error",
					error: { type: "rate_limit_error", message: "x" },
				}),
			);
			res.end();
		});
		const { error } = await failing(client());
		expect(error.kind).toBe("rate_limit");
	});

	test("connection refused -> unavailable / connection; a silent provider -> timeout / timeout", async () => {
		const dead = new AnthropicLlmClient({
			apiKey: API_KEY,
			model: "claude-opus-5-5",
			// Round 4: a refusal is immediate; the deadline must never win under load.
			timeoutMs: 30_000,
			baseURL: "http://127.0.0.1:1",
		});
		const refused = await failing(dead);
		expect([refused.error.kind, refused.error.detail]).toEqual([
			"unavailable",
			"connection",
		]);
		provider.on(() => undefined);
		// Round 4: a deadline that leaves the request ample time to arrive under load (the
		// provider never answers, so the outcome does not depend on the figure).
		const silent = await failing(
			client("claude-opus-5-5", { timeoutMs: 2000 }),
		);
		expect([silent.error.kind, silent.error.detail]).toEqual([
			"timeout",
			"timeout",
		]);
		expect(provider.seen).toHaveLength(1);
	});

	test("the timeout and the retry count are explicit: no SDK retry, the request timeout is the configured one", () => {
		expect(
			client("claude-opus-5-5", { timeoutMs: 1234 }).toJSON(),
		).toMatchObject({
			timeout_ms: 1234,
			max_retries: 0,
		});
	});
});

describe("ME-10 server-side refusal fallback", () => {
	test("off by configuration: no fallbacks, no beta header", async () => {
		provider.on(ok());
		await collect(client("claude-opus-5-5", { refusalFallbacks: false }));
		expect(Object.hasOwn(body(), "fallbacks")).toBe(false);
		expect(provider.seen[0]?.headers["anthropic-beta"]).toBeUndefined();
	});

	test("a pre-output fallback is delivered normally and logged; the switch point is kept for the replay", async () => {
		provider.on(
			sseReply([
				messageStartFrom("claude-opus-5"),
				fallbackStart(0, "claude-opus-5-5", "claude-opus-5"),
				blockStop(0),
				textStart(1),
				textDelta(1, "Hello."),
				blockStop(1),
				...messageEnd("end_turn"),
			]),
		);
		const events = await collect(client());
		expect(events.map((e) => e.type)).toEqual(["text_delta", "done"]);
		expect(warnings.map((w) => w.obj.event)).toEqual([
			"model_served_by_fallback",
		]);
		expect(warnings[0]?.obj).toMatchObject({
			requested_model: "claude-opus-5-5",
			served_model: "claude-opus-5",
		});
	});

	test("a mid-output fallback: reasoning before the last switch point is left out of the replay, the switch point stays in place", async () => {
		provider.on(
			sseReply([
				messageStart(),
				thinkingStart(0),
				signatureDelta(0, "SIG-DECLINED"),
				blockStop(0),
				textStart(1),
				textDelta(1, "Sure, "),
				blockStop(1),
				fallbackStart(2, "claude-opus-5-5", "claude-opus-5"),
				blockStop(2),
				thinkingStart(3),
				signatureDelta(3, "SIG-RESCUE"),
				blockStop(3),
				textStart(4),
				textDelta(4, "let me check."),
				blockStop(4),
				toolStart(5, "toolu_1", "get_business_info"),
				jsonDelta(5, '{"topic":"hours"}'),
				blockStop(5),
				...messageEnd("tool_use"),
			]),
		);
		const c = client();
		const events = await collect(c);
		expect(events.map((e) => e.type)).toEqual([
			"text_delta",
			"text_delta",
			"tool_call",
			"done",
		]);
		const done = events.at(-1);
		provider.on(ok());
		await collect(c, {
			...baseRequest,
			messages: [
				{ role: "user", text: "Hi" },
				{
					role: "assistant",
					// MR-4 (review round 1): the text the caller heard (was "", which is now stale).
					text: "Sure, let me check.",
					tool_calls: [
						{
							id: "toolu_1",
							name: "get_business_info",
							arguments: { topic: "hours" },
						},
					],
					...(done?.type === "done" && done.content !== undefined
						? { provider_content: done.content }
						: {}),
				},
				toolResult,
			],
		});
		const replayed = (
			body(1).messages as { content: Record<string, unknown>[] }[]
		)[1]?.content;
		expect(replayed?.map((b) => b.type)).toEqual([
			"text",
			"fallback",
			"thinking",
			"text",
			"tool_use",
		]);
		expect(replayed?.[1]).toEqual({
			type: "fallback",
			from: { model: "claude-opus-5-5" },
			to: { model: "claude-opus-5" },
			trigger: { type: "refusal" },
		});
		expect(JSON.stringify(replayed)).not.toContain("SIG-DECLINED");
		expect(JSON.stringify(replayed)).toContain("SIG-RESCUE");
	});

	test("a response without a tool call carries no content to replay (nothing would read it)", async () => {
		provider.on(
			sseReply([
				messageStart(),
				thinkingStart(0),
				signatureDelta(0, "S"),
				blockStop(0),
				textStart(1),
				textDelta(1, "Hello."),
				blockStop(1),
				...messageEnd("end_turn"),
			]),
		);
		const events = await collect(client());
		const done = events.at(-1);
		expect(done?.type === "done" && done.content).toBe(undefined);
	});

	test("a fallback that begins after a tool block: unusable, and no tool call reaches the caller", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_1", "get_business_info"),
				jsonDelta(0, '{"topic":"hours"}'),
				blockStop(0),
				fallbackStart(1, "claude-opus-5-5", "claude-opus-5"),
				blockStop(1),
				...messageEnd("end_turn"),
			]),
		);
		const { error, events } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe(
			"fallback_after_tool_call",
		);
		expect(events.some((e) => e.type === "tool_call")).toBe(false);
	});

	test("the whole chain refused: a final refusal is unusable (stop_refusal)", async () => {
		provider.on(
			sseReply([
				messageStart(),
				fallbackStart(0, "claude-opus-5-5", "claude-opus-5"),
				blockStop(0),
				...messageEndWith({
					stop_reason: "refusal",
					stop_details: { category: "cyber" },
				}),
			]),
		);
		const { error } = await failing(client());
		expect((error as LlmUnusableResponse).reason).toBe("stop_refusal");
	});
});

describe("ME-12 usage includes thinking", () => {
	test("output_tokens is the billed total, reasoning included; input counts cached and uncached", async () => {
		provider.on(
			sseReply([
				{
					...messageStart(),
					message: {
						...(messageStart().message as Record<string, unknown>),
						usage: {
							input_tokens: 10,
							output_tokens: 1,
							cache_creation_input_tokens: 5,
							cache_read_input_tokens: 100,
						},
					},
				},
				thinkingStart(0),
				signatureDelta(0, "S"),
				blockStop(0),
				textStart(1),
				textDelta(1, "Hi."),
				blockStop(1),
				...messageEndWith({
					stop_reason: "end_turn",
					output_tokens: 700,
					thinking_tokens: 650,
				}),
			]),
		);
		const events = await collect(client());
		expect(events.at(-1)).toMatchObject({
			type: "done",
			usage: { input_tokens: 115, output_tokens: 700 },
		});
	});
	test("with server-side fallbacks, every attempt's usage is counted (top-level usage covers only the serving one)", async () => {
		const attempt = (type: string, input: number, output: number) => ({
			type,
			model: "m",
			input_tokens: input,
			output_tokens: output,
			cache_creation_input_tokens: 1,
			cache_read_input_tokens: 2,
			cache_creation: null,
		});
		provider.on(
			sseReply([
				messageStartFrom("claude-opus-5"),
				textStart(0),
				textDelta(0, "Hi."),
				blockStop(0),
				...messageEndWith({
					stop_reason: "end_turn",
					output_tokens: 40,
					iterations: [
						attempt("message", 100, 300),
						attempt("fallback_message", 120, 40),
					],
				}),
			]),
		);
		const events = await collect(client());
		expect(events.at(-1)).toMatchObject({
			type: "done",
			usage: { input_tokens: 100 + 3 + 120 + 3, output_tokens: 340 },
		});
		// A sticky turn: no fallback block, the served-by signal is the fallback_message entry.
		expect(warnings.map((w) => w.obj)).toEqual([
			{
				event: "model_served_by_fallback",
				requested_model: "claude-opus-5-5",
				served_model: "claude-opus-5",
			},
		]);
	});
});
