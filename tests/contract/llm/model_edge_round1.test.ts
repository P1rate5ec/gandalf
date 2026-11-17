/**
 * Model edge, fix round 1 (review of 486a911: MR-2, MR-4, MR-5, MR-6, MR-7, MR-9, MR-13), the
 * receptionist's adapter against the local fake provider. The reviewer's probes
 * (its review_probes.test.ts) are adopted here inverted: each now asserts the fixed behaviour.
 * Nothing here has met the real API.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import {
	LlmError,
	type LlmEvent,
	type LlmMessage,
	type LlmRequest,
	LlmUnusableResponse,
	type ModelEffort,
} from "../../../src/adapters/llm/port.js";
import {
	blockStop,
	FakeProvider,
	fallbackStart,
	frame,
	heldResponse,
	httpErrorSaying,
	jsonDelta,
	messageEnd,
	messageEndWith,
	messageStart,
	messageStartFrom,
	signatureDelta,
	sseReply,
	startSse,
	textDelta,
	textStart,
	thinkingStart,
	toolStart,
} from "./fake_provider.js";

const KEY = "sk-test-ROUND1-KEY"; // gitleaks:allow (fake key)
const base: LlmRequest = {
	system: "S",
	messages: [{ role: "user", text: "Hi" }],
	tools: [
		{
			name: "get_business_info",
			description: "d",
			input_schema: {
				type: "object",
				properties: { topic: { type: "string" } },
				required: ["topic"],
				additionalProperties: false,
			},
		},
	],
	max_output_tokens: 400,
};

let provider: FakeProvider;
let warnings: Record<string, unknown>[];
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
	extra: { timeoutMs?: number; effort?: ModelEffort } = {},
) {
	return new AnthropicLlmClient({
		apiKey: KEY,
		model,
		timeoutMs: extra.timeoutMs ?? 5000,
		baseURL: provider.baseURL,
		...(extra.effort === undefined ? {} : { effort: extra.effort }),
		logger: { warn: (obj) => warnings.push(obj) },
	});
}

async function run(
	c: AnthropicLlmClient,
	request: LlmRequest = base,
	signal = new AbortController().signal,
): Promise<{ events: LlmEvent[]; error: unknown }> {
	const events: LlmEvent[] = [];
	let error: unknown;
	try {
		for await (const e of c.stream(request, signal)) events.push(e);
	} catch (e) {
		error = e;
	}
	return { events, error };
}

const ok = () => sseReply([messageStart(), ...messageEnd("end_turn")]);
const body = (i = 0) => provider.seen[i]?.body ?? {};

describe("MR-2 a tool block repeated in one response is an unusable response", () => {
	test("a repeated content_block_stop for one tool block: unusable (tool_block_repeated), no tool call released", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_1", "get_business_info"),
				jsonDelta(0, '{"topic":"hours"}'),
				blockStop(0),
				blockStop(0),
				...messageEnd("tool_use"),
			]),
		);
		const { events, error } = await run(client());
		expect(error).toBeInstanceOf(LlmUnusableResponse);
		expect((error as LlmUnusableResponse).reason).toBe("tool_block_repeated");
		expect(events.filter((e) => e.type === "tool_call")).toHaveLength(0);
	});

	test("two tool blocks with the same id: unusable (tool_block_repeated), neither released", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_dup", "get_business_info"),
				jsonDelta(0, '{"topic":"hours"}'),
				blockStop(0),
				toolStart(1, "toolu_dup", "get_business_info"),
				jsonDelta(1, '{"topic":"area"}'),
				blockStop(1),
				...messageEnd("tool_use"),
			]),
		);
		const { events, error } = await run(client());
		expect((error as LlmUnusableResponse).reason).toBe("tool_block_repeated");
		expect(events.filter((e) => e.type === "tool_call")).toHaveLength(0);
	});

	test("a repeated stop for a text block is harmless: the response is used", async () => {
		provider.on(
			sseReply([
				messageStart(),
				textStart(0),
				textDelta(0, "We open at nine."),
				blockStop(0),
				blockStop(0),
				...messageEnd("end_turn"),
			]),
		);
		const { events, error } = await run(client());
		expect(error).toBeUndefined();
		expect(events.at(-1)?.type).toBe("done");
	});

	test("sound (reviewer's probe): hostile shapes never throw anything but an LlmError, and __proto__ stays an own key", async () => {
		const cases: Record<string, unknown>[][] = [
			[messageStart(), textDelta(5, "x"), ...messageEnd("end_turn")],
			[
				messageStart(),
				{
					type: "content_block_start",
					index: 0,
					content_block: { type: "mystery" },
				},
				{
					type: "content_block_delta",
					index: 0,
					delta: { type: "mystery_delta" },
				},
				blockStop(0),
				...messageEnd("end_turn"),
			],
			[
				messageStart(),
				42 as unknown as Record<string, unknown>,
				...messageEnd("end_turn"),
			],
		];
		for (const events of cases) {
			provider.on(sseReply(events));
			const { error } = await run(client());
			if (error !== undefined) expect(error).toBeInstanceOf(LlmError);
		}
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_p", "x".repeat(10_000)),
				jsonDelta(0, '{"__proto__":{"polluted":true},"topic":"\\ud800"}'),
				blockStop(0),
				...messageEnd("tool_use"),
			]),
		);
		const { events, error } = await run(client());
		expect(error).toBeUndefined();
		const call = events.find((e) => e.type === "tool_call");
		const args = call?.type === "tool_call" ? (call.arguments as object) : {};
		expect(Object.hasOwn(args, "__proto__")).toBe(true);
		expect(Object.getPrototypeOf(args)).toBe(Object.prototype);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});
});

describe("MR-7 the adapter's timeoutMs bounds the whole stream", () => {
	test("after the headers arrive, a stream that never ends fails as a timeout, cut by the adapter", async () => {
		// Order, not elapsed time (round 4): the headers and the first event are sent, then the
		// rest is held (pings keep the stream alive) until the call has settled; the stream
		// never ends on its own, so only the adapter's deadline can settle it.
		const held = heldResponse({
			prelude: (_req, res) => {
				startSse(res);
				res.write(frame(messageStart()));
				const ping = setInterval(() => res.write(frame({ type: "ping" })), 50);
				res.on("close", () => clearInterval(ping));
			},
			release: (_req, res) => {
				res.write(frame(messageEnd("end_turn")[0] as Record<string, unknown>));
				res.end(frame({ type: "message_stop" }));
			},
		});
		provider.on(held.handler);
		const { error } = await run(client("claude-opus-5-5", { timeoutMs: 2000 }));
		expect(held.opened).toBe(false);
		expect(error).toBeInstanceOf(LlmError);
		expect([(error as LlmError).kind, (error as LlmError).detail]).toEqual([
			"timeout",
			"timeout",
		]);
		expect(await provider.connectionClosedEarly).toBe(true);
		held.open();
	});

	test("the caller's own abort is still an abort, not a timeout", async () => {
		// Order, not a timer (round 4): the abort comes once the headers and the first event
		// were sent; the stream is held, so only the abort can settle the call.
		const held = heldResponse({
			prelude: (_req, res) => {
				startSse(res);
				res.write(frame(messageStart()));
				const ping = setInterval(() => res.write(frame({ type: "ping" })), 50);
				res.on("close", () => clearInterval(ping));
			},
		});
		provider.on(held.handler);
		const controller = new AbortController();
		void held.received.then(() => controller.abort());
		const { error } = await run(
			client("claude-opus-5-5", { timeoutMs: 60_000 }),
			base,
			controller.signal,
		);
		expect(held.opened).toBe(false);
		expect((error as LlmError).kind).toBe("aborted");
		held.open();
	});

	test("a response that completes inside the time is unaffected", async () => {
		provider.on(ok());
		// A generous deadline (round 4): a completed response must not depend on machine load.
		const { events, error } = await run(
			client("claude-opus-5-5", { timeoutMs: 30_000 }),
		);
		expect(error).toBeUndefined();
		expect(events.at(-1)?.type).toBe("done");
	});
});

const thinkingTool = (sig: string, id: string, text = "") =>
	sseReply([
		messageStart(),
		thinkingStart(0),
		signatureDelta(0, sig),
		blockStop(0),
		...(text === "" ? [] : [textStart(1), textDelta(1, text), blockStop(1)]),
		toolStart(2, id, "get_business_info"),
		jsonDelta(2, '{"topic":"hours"}'),
		blockStop(2),
		...messageEnd("tool_use"),
	]);

/** One in-turn round: the assistant message as the loop records it (text as emitted). */
async function round(
	c: AnthropicLlmClient,
	messages: LlmMessage[],
	id: string,
	spoken = "",
): Promise<LlmMessage> {
	const { events, error } = await run(c, { ...base, messages });
	expect(error).toBeUndefined();
	const done = events.at(-1);
	return {
		role: "assistant",
		text: spoken,
		tool_calls: [
			{ id, name: "get_business_info", arguments: { topic: "hours" } },
		],
		...(done?.type === "done" && done.content !== undefined
			? { provider_content: done.content }
			: {}),
	};
}
const result = (id: string): LlmMessage => ({
	role: "tool",
	tool_call_id: id,
	name: "get_business_info",
	content: '{"status":"ok"}',
	is_error: false,
});
const user: LlmMessage = { role: "user", text: "Book me" };
const refuseSig1 =
	(otherwise: ReturnType<typeof sseReply>): ReturnType<typeof sseReply> =>
	(req, res, raw) => {
		if (req.bodyText.includes("SIG-1"))
			httpErrorSaying(
				400,
				"invalid_request_error",
				"bound to a different conversation",
			)(req, res, raw);
		else otherwise(req, res, raw);
	};

describe("MR-4 the model is never told it said what the caller did not hear", () => {
	test("text the guard replaced: the message is sent as spoken, and no reasoning block from it on", async () => {
		const c = client();
		provider.on(
			thinkingTool("SIG-1", "t1", "You are booked for Tuesday at ten."),
		);
		const a1 = await round(
			c,
			[user],
			"t1",
			"Let me get someone to confirm that for you.",
		);
		provider.on(thinkingTool("SIG-2", "t2"));
		const a2 = await round(c, [user, a1, result("t1")], "t2");
		provider.on(ok());
		await run(c, {
			...base,
			messages: [user, a1, result("t1"), a2, result("t2")],
		});
		for (const i of [1, 2]) {
			const sent = JSON.stringify(body(i).messages);
			expect(sent).toContain("Let me get someone to confirm that for you.");
			expect(sent).not.toContain("You are booked for Tuesday at ten.");
			expect(sent).not.toContain("SIG-1");
		}
		// The second round's own blocks come after the stale message: also left out.
		expect(JSON.stringify(body(2).messages)).not.toContain("SIG-2");
		const messages = body(1).messages as { content: unknown[] }[];
		expect(messages[1]?.content).toEqual([
			{ type: "text", text: "Let me get someone to confirm that for you." },
			{
				type: "tool_use",
				id: "t1",
				name: "get_business_info",
				input: { topic: "hours" },
			},
		]);
	});

	test("text dropped before the tool call (nothing was said): sent as spoken, the tool call alone", async () => {
		const c = client();
		provider.on(thinkingTool("SIG-1", "t1", "Let me check that."));
		const a1 = await round(c, [user], "t1", "");
		provider.on(ok());
		await run(c, { ...base, messages: [user, a1, result("t1")] });
		const messages = body(1).messages as { content: unknown[] }[];
		expect(messages[1]?.content).toEqual([
			{
				type: "tool_use",
				id: "t1",
				name: "get_business_info",
				input: { topic: "hours" },
			},
		]);
	});

	test("the same words, spaced differently by the sentence splitter, still count as heard: replayed unchanged", async () => {
		const c = client();
		provider.on(thinkingTool("SIG-1", "t1", "Sure.\nLet me  check."));
		const a1 = await round(c, [user], "t1", "Sure. Let me check.");
		provider.on(ok());
		await run(c, { ...base, messages: [user, a1, result("t1")] });
		const sent = JSON.stringify(body(1).messages);
		expect(sent).toContain("SIG-1");
		expect(warnings).toEqual([]);
	});
});

describe("MR-6 after the 400 backstop, later rounds of the turn do not repeat the refused request", () => {
	test("round three sends one request, without the refused round's blocks (the reviewer's probe, inverted)", async () => {
		const c = client();
		provider.on(thinkingTool("SIG-1", "t1"));
		const a1 = await round(c, [user], "t1");
		provider.on(refuseSig1(thinkingTool("SIG-2", "t2")));
		const a2 = await round(c, [user, a1, result("t1")], "t2");
		const before = provider.seen.length;
		provider.on(refuseSig1(ok()));
		const { error } = await run(c, {
			...base,
			messages: [user, a1, result("t1"), a2, result("t2")],
		});
		expect(error).toBeUndefined();
		expect(provider.seen.length - before).toBe(1);
		const sent = provider.seen[before]?.bodyText ?? "";
		expect(sent).not.toContain("SIG-1");
		// Round two answered the stripped request; its own block is still valid and goes back.
		expect(sent).toContain("SIG-2");
	});
});

describe("MR-5 an unusable response carries the usage it read; a fallback-served one says so", () => {
	test("a refusal after a fallback: the error carries every attempt's usage and the fallback flag", async () => {
		provider.on(
			sseReply([
				messageStart(),
				...messageEndWith({
					stop_reason: "refusal",
					output_tokens: 4000,
					iterations: [
						{ type: "message", input_tokens: 3000, output_tokens: 4000 },
						{
							type: "fallback_message",
							input_tokens: 3000,
							output_tokens: 4000,
						},
					],
				}),
			]),
		);
		const { error } = await run(client());
		expect(error).toBeInstanceOf(LlmUnusableResponse);
		const e = error as LlmUnusableResponse;
		expect(e.usage).toEqual({ input_tokens: 6000, output_tokens: 8000 });
		expect(e.served_by_fallback).toBe(true);
	});

	test("a max_tokens stop: the error carries the response's usage", async () => {
		provider.on(
			sseReply([
				messageStart(30),
				...messageEndWith({ stop_reason: "max_tokens", output_tokens: 4496 }),
			]),
		);
		const { error } = await run(client("claude-haiku-5-5"));
		const e = error as LlmUnusableResponse;
		expect(e.reason).toBe("stop_max_tokens");
		expect(e.usage?.output_tokens).toBe(4496);
		expect(e.served_by_fallback).toBe(false);
	});

	test("a malformed tool block before the end: no usage was read, none is claimed", async () => {
		provider.on(
			sseReply([
				messageStart(),
				toolStart(0, "toolu_1", "get_business_info"),
				jsonDelta(0, "{not json"),
				blockStop(0),
				...messageEnd("tool_use"),
			]),
		);
		const { error } = await run(client());
		expect((error as LlmUnusableResponse).reason).toBe(
			"tool_input_unparseable",
		);
		expect((error as LlmUnusableResponse).usage).toBeUndefined();
	});

	test("a clean response a fallback model served says so on done; an ordinary one does not", async () => {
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
		const served = (await run(client())).events.at(-1);
		expect(served).toMatchObject({ type: "done", served_by_fallback: true });
		provider.on(ok());
		const plain = (await run(client())).events.at(-1);
		expect(
			plain?.type === "done" && Object.hasOwn(plain, "served_by_fallback"),
		).toBe(false);
	});
});

describe("MR-9 the reasoning allowance scales with effort", () => {
	test.each([
		["low", 400 + 4096],
		["medium", 400 + 16_000],
		["high", 400 + 16_000],
		["xhigh", 400 + 64_000],
		["max", 400 + 64_000],
	] as const)("effort %s: max_tokens %i", async (effort, expected) => {
		provider.on(ok());
		await run(client("claude-opus-5-5", { effort }));
		expect(body().max_tokens).toBe(expected);
		expect(body().output_config).toEqual({ effort });
		expect(body().stream).toBe(true);
	});
});

describe("MR-13 every current model id the repository names is in the capability table", () => {
	test.each(["claude-fable-5-2", "claude-opus-5"])(
		"%s: adaptive thinking, the configured effort, strict tools, fallbacks on the beta endpoint, no warning",
		async (model) => {
			provider.on(ok());
			await run(client(model));
			const b = body();
			expect(b.thinking).toEqual({ type: "adaptive" });
			expect(b.output_config).toEqual({ effort: "low" });
			expect((b.tools as Record<string, unknown>[])[0]?.strict).toBe(true);
			expect(b.fallbacks).toBe("default");
			expect(provider.seen[0]?.headers["anthropic-beta"]).toContain(
				"server-side-fallback-2026-07-01",
			);
			expect(b.max_tokens).toBe(400 + 4096);
			expect(warnings).toEqual([]);
		},
	);

	test("an id outside the table keeps the conservative shape and its one warning", async () => {
		provider.on(ok());
		await run(client("claude-unlisted-9"));
		const b = body();
		expect(Object.hasOwn(b, "thinking")).toBe(false);
		expect(Object.hasOwn(b, "output_config")).toBe(false);
		expect(Object.hasOwn(b, "fallbacks")).toBe(false);
		expect(warnings).toHaveLength(1);
	});
});
