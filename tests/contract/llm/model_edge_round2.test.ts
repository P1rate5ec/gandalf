/**
 * Model edge, fix round 2 (re-review of 3a83231). MR2-1: the spend meter charges the model that
 * actually served a fallback response when that model is outside the requested model's chain
 * (its price if listed, else the whole reservation, with a warning naming the model and no
 * content); inside the chain the dearest rate of the chain stays the charge (an upper bound).
 * The reviewer's MR2-1 probe (review_probes_r2.test.ts) is adopted inverted; its CHECK probes
 * for MR-4, MR-5, MR-7 and MR-9 are adopted as regression tests. Proven against a local fake
 * provider only.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
	type LlmMessage,
	type LlmRequest,
	LlmUnusableResponse,
	requestTokenCeiling,
} from "../../../src/adapters/llm/port.js";
import {
	MeteredLlmClient,
	receptionistEstimate,
} from "../../../src/evals/metered.js";
import type { SpendGuard, SpendOutcome } from "../../../src/evals/ports.js";
import {
	blockStop,
	FakeProvider,
	frame,
	heldResponse,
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

const KEY = "sk-test-ROUND2-PROBE-KEY"; // gitleaks:allow (fake key)
const SPOKEN = "Hello there.";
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
beforeEach(async () => {
	provider = new FakeProvider();
	await provider.start();
});
afterEach(async () => {
	await provider.stop();
});

function client(model = "claude-opus-5-5", timeoutMs = 5000, effort?: "xhigh") {
	return new AnthropicLlmClient({
		apiKey: KEY,
		model,
		timeoutMs,
		baseURL: provider.baseURL,
		logger: { warn: () => undefined },
		...(effort === undefined ? {} : { effort }),
	});
}

async function run(
	c: LlmClient,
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
/** A stream that is begun (headers, message_start, pings) and then held until the test opens it. */
const held = () =>
	heldResponse({
		prelude: (_req, res) => {
			startSse(res);
			res.write(frame(messageStart()));
			const ping = setInterval(() => res.write(frame({ type: "ping" })), 50);
			res.on("close", () => clearInterval(ping));
		},
	});
const timeouts = () =>
	process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

const guard = (outcomes: SpendOutcome[]): SpendGuard => ({
	beforeRequest: () => undefined,
	afterRequest: (_r, o) => outcomes.push(o),
});

type Warning = { fields: Record<string, unknown>; message: string };
const recorder = () => {
	const warnings: Warning[] = [];
	return {
		warnings,
		logger: {
			warn: (fields: Record<string, unknown>, message: string) =>
				warnings.push({ fields, message }),
		},
	};
};

/**
 * A fallback-served end_turn reply: two attempts billed, the second the serving one. Unless a
 * start is given, message_start names no model, so the iterations entry (if any) names it.
 */
function fallbackReply(options: {
	start?: Record<string, unknown>;
	entryModel?: string;
	stop?: string;
}) {
	const entry: Record<string, unknown> = {
		type: "fallback_message",
		input_tokens: 10,
		output_tokens: 7,
		...(options.entryModel === undefined ? {} : { model: options.entryModel }),
	};
	return sseReply([
		options.start ?? startWithoutModel(),
		textStart(0),
		textDelta(0, SPOKEN),
		blockStop(0),
		...messageEndWith({
			stop_reason: options.stop ?? "end_turn",
			iterations: [
				{ type: "message", input_tokens: 10, output_tokens: 0 },
				entry,
			],
		}),
	]);
}

/** A message_start without a model field. */
function startWithoutModel(): Record<string, unknown> {
	const start = messageStart();
	const message = { ...(start.message as Record<string, unknown>) };
	delete message.model;
	return { ...start, message };
}

async function metered(
	reply: ReturnType<typeof sseReply>,
	model = "claude-opus-5-5",
) {
	const outcomes: SpendOutcome[] = [];
	const log = recorder();
	provider.on(reply);
	const m = new MeteredLlmClient(client(model), model, guard(outcomes), {
		logger: log.logger,
	});
	const { error } = await run(m);
	return { outcomes, warnings: log.warnings, error };
}

const chargedModel = (o: SpendOutcome | undefined): string | undefined =>
	o?.kind === "usage" ? o.usage.model : undefined;

describe("MR2-1 the meter charges the model that served, when it is outside the chain", () => {
	test("inverted probe: Fable 5.2 ($8/$40) serving an Opus 5.5 request is charged at Fable 5.2, with a warning naming it", async () => {
		const { outcomes, warnings, error } = await metered(
			fallbackReply({ start: messageStartFrom("claude-fable-5-2") }),
		);
		expect(error).toBeUndefined();
		expect(outcomes).toHaveLength(1);
		expect(outcomes[0]?.kind).toBe("usage");
		expect(chargedModel(outcomes[0])).toBe("claude-fable-5-2");
		if (outcomes[0]?.kind === "usage") {
			expect(outcomes[0].usage.cache_creation_input_tokens).toBe(20);
			expect(outcomes[0].usage.output_tokens).toBe(7);
		}
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.fields).toMatchObject({
			requested_model: "claude-opus-5-5",
			served_model: "claude-fable-5-2",
		});
		expect(JSON.stringify(warnings)).not.toContain(SPOKEN);
	});

	test("the iterations entry's model names the serving model when message_start names none", async () => {
		const { outcomes, warnings } = await metered(
			fallbackReply({
				start: startWithoutModel(),
				entryModel: "claude-fable-5-2",
			}),
		);
		expect(chargedModel(outcomes[0])).toBe("claude-fable-5-2");
		expect(warnings[0]?.fields).toMatchObject({
			served_model: "claude-fable-5-2",
		});
	});

	test("a serving model inside the chain is still charged at the chain's dearest rate, with no warning", async () => {
		const dearest = receptionistEstimate("claude-opus-5-5", base).model;
		const { outcomes, warnings } = await metered(
			fallbackReply({ entryModel: "claude-opus-4-8" }),
		);
		expect(["claude-opus-5", "claude-opus-4-8"]).toContain(dearest);
		expect(chargedModel(outcomes[0])).toBe(dearest);
		expect(warnings).toHaveLength(0);
	});

	test("a serving model outside the chain with no price is charged the whole reservation, with a warning", async () => {
		const estimate = receptionistEstimate("claude-opus-5-5", base);
		const { outcomes, warnings } = await metered(
			fallbackReply({ entryModel: "claude-unlisted-9" }),
		);
		expect(outcomes).toEqual([{ kind: "unknown", estimate }]);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.fields).toMatchObject({
			requested_model: "claude-opus-5-5",
			served_model: "claude-unlisted-9",
		});
	});

	test("a fallback that served with no model named anywhere is charged the whole reservation, with a warning", async () => {
		const estimate = receptionistEstimate("claude-opus-5-5", base);
		const { outcomes, warnings } = await metered(
			fallbackReply({ start: startWithoutModel() }),
		);
		expect(outcomes).toEqual([{ kind: "unknown", estimate }]);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.fields).toMatchObject({
			requested_model: "claude-opus-5-5",
			served_model: null,
		});
	});

	test("a cheaper serving model outside the chain is charged at the chain's dearest rate (an upper bound for the declined attempts)", async () => {
		const dearest = receptionistEstimate("claude-opus-5-5", base).model;
		const { outcomes, warnings } = await metered(
			fallbackReply({ entryModel: "claude-haiku-5-5" }),
		);
		expect(chargedModel(outcomes[0])).toBe(dearest);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.fields).toMatchObject({
			served_model: "claude-haiku-5-5",
		});
	});

	test("an unusable response served outside the chain is charged at the serving model too", async () => {
		const { outcomes, warnings, error } = await metered(
			fallbackReply({ entryModel: "claude-fable-5-2", stop: "refusal" }),
		);
		expect(error).toBeInstanceOf(LlmUnusableResponse);
		expect(chargedModel(outcomes[0])).toBe("claude-fable-5-2");
		expect(warnings).toHaveLength(1);
	});

	test("a model name that is not a model id is never logged as given", async () => {
		const { outcomes, warnings } = await metered(
			fallbackReply({ entryModel: "Caller said: my card is 4242" }),
		);
		expect(outcomes[0]?.kind).toBe("unknown");
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.fields).toMatchObject({ served_model: null });
		expect(JSON.stringify(warnings)).not.toContain("4242");
	});

	test("a response the requested model served is charged at it, with no warning", async () => {
		const { outcomes, warnings } = await metered(
			sseReply([
				messageStartFrom("claude-opus-5-5"),
				textStart(0),
				textDelta(0, SPOKEN),
				blockStop(0),
				...messageEnd("end_turn"),
			]),
		);
		expect(chargedModel(outcomes[0])).toBe("claude-opus-5-5");
		expect(warnings).toHaveLength(0);
	});
});

describe("regression (adopted CHECK probes): MR-7 whole-stream deadline", () => {
	test("a later round's stream that never ends is cut at timeoutMs as a timeout", async () => {
		// Order, not elapsed time (round 4): the later round's stream is held until the call has
		// settled, so only the adapter's deadline (3,000 ms, ample for the first round under
		// load) can settle it.
		const c = client("claude-opus-5-5", 3000);
		provider.on(ok());
		expect((await run(c)).error).toBeUndefined();
		const stalled = held();
		provider.on(stalled.handler);
		const { error } = await run(c);
		expect(stalled.opened).toBe(false);
		expect(error).toBeInstanceOf(LlmError);
		expect((error as LlmError).kind).toBe("timeout");
		expect(await provider.connectionClosedEarly).toBe(true);
		stalled.open();
	});
	test("the caller's abort during the stream is not reported as a timeout", async () => {
		// Order, not a timer (round 4): the abort comes once the stream has begun.
		const c = client("claude-opus-5-5", 60_000);
		const stalled = held();
		provider.on(stalled.handler);
		const ctl = new AbortController();
		void stalled.received.then(() => ctl.abort());
		const { error } = await run(c, base, ctl.signal);
		expect(stalled.opened).toBe(false);
		expect(error).toBeInstanceOf(LlmError);
		expect((error as LlmError).kind).not.toBe("timeout");
		stalled.open();
	});
	test("no deadline timer outlives a finished stream", async () => {
		const c = client("claude-opus-5-5", 60_000);
		provider.on(ok());
		await run(c);
		const before = timeouts();
		for (let i = 0; i < 5; i++) await run(c);
		expect(timeouts()).toBeLessThanOrEqual(before);
	});
});

describe("regression (adopted CHECK probes): MR-4 the whitespace exemption", () => {
	const round = () =>
		sseReply([
			messageStart(),
			thinkingStart(0),
			signatureDelta(0, "SIG-W"),
			blockStop(0),
			textStart(1),
			textDelta(1, "Let me check "),
			textDelta(1, "that."),
			blockStop(1),
			toolStart(2, "t1", "get_business_info"),
			jsonDelta(2, '{"topic":"hours"}'),
			blockStop(2),
			...messageEnd("tool_use"),
		]);
	async function second(spoken: string): Promise<string> {
		const c = client();
		provider.on(round());
		const { events } = await run(c);
		const done = events.at(-1);
		const a = {
			role: "assistant",
			text: spoken,
			tool_calls: [
				{ id: "t1", name: "get_business_info", arguments: { topic: "hours" } },
			],
			...(done?.type === "done" && done.content !== undefined
				? { provider_content: done.content }
				: {}),
		} as LlmMessage;
		provider.on(ok());
		await run(c, {
			...base,
			messages: [
				{ role: "user", text: "Hi" },
				a,
				{
					role: "tool",
					tool_call_id: "t1",
					name: "get_business_info",
					content: "{}",
					is_error: false,
				},
			],
		});
		return JSON.stringify(provider.seen.at(-1)?.body.messages);
	}
	test("a whitespace-only difference keeps the reasoning and the captured text", async () => {
		expect(await second("  Let me check\nthat. ")).toContain("SIG-W");
	});
	test("one changed character makes it stale: heard text sent, no reasoning", async () => {
		const sent = await second("Let me check that!");
		expect(sent).not.toContain("SIG-W");
		expect(sent).toContain("Let me check that!");
	});
	test("words joined differently are not 'the same words'", async () => {
		expect(await second("Let me checkthat.")).not.toContain("SIG-W");
	});
});

describe("regression (adopted CHECK probes): MR-5 spend with fallbacks", () => {
	test("an unusable response's iterations are charged, at the dearest model of the chain", async () => {
		const outcomes: SpendOutcome[] = [];
		provider.on(
			sseReply([
				// Adopted with one change: the probe's message_start named the fixture's "fake-model";
				// since MR2-1 a serving model outside the chain is charged differently, so it names
				// a chain model here (the reference: the response's model is the serving one).
				messageStartFrom("claude-opus-4-8"),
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
		const m = new MeteredLlmClient(
			client(),
			"claude-opus-5-5",
			guard(outcomes),
			{ logger: { warn: () => undefined } },
		);
		const { error } = await run(m);
		expect(error).toBeInstanceOf(LlmUnusableResponse);
		expect(outcomes).toHaveLength(1);
		const o = outcomes[0];
		expect(o?.kind).toBe("usage");
		if (o?.kind !== "usage") return;
		expect(o.usage.output_tokens).toBe(8000);
		expect(o.usage.cache_creation_input_tokens).toBe(6000);
		expect(["claude-opus-5", "claude-opus-4-8"]).toContain(o.usage.model);
	});
	test("the opus-5-5 estimate reserves three attempts at a fallback's (dearer) rate", () => {
		const e = receptionistEstimate("claude-opus-5-5", base);
		expect(e.max_output_tokens).toBe(3 * requestTokenCeiling(base));
		expect(["claude-opus-5", "claude-opus-4-8"]).toContain(e.model);
	});
});

describe("regression (adopted CHECK probe): MR-9 the allowance on the streamed path", () => {
	test("xhigh sends max_tokens = reply + 64,000 on a streamed request", async () => {
		provider.on(ok());
		await run(client("claude-opus-5-5", 5000, "xhigh"));
		const body = provider.seen.at(-1)?.body as Record<string, unknown>;
		expect(body.stream).toBe(true);
		expect(body.max_tokens).toBe(400 + 64_000);
		expect(requestTokenCeiling(base, "xhigh")).toBe(64_400);
	});
});
