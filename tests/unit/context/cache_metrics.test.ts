// C2: a prompt-cache hit-rate metric. The done event's usage keeps the provider's cache split
// (read and write) next to the totals; a pure module turns per-turn samples into a hit rate and
// a summary; the receptionist records each turn's usage on its per-turn metrics (R-22), the
// turn_end event and the call summary, as numbers only.
//
// Field meaning, kept from ME-12 (tests/contract/llm/model_edge.test.ts "input counts cached and
// uncached"): `input_tokens` is the whole prompt, cached and uncached together.
// `cache_read_tokens` and `cache_write_tokens` are the parts of it read from and written to the
// cache, so the uncached part is input - read - write, and the hit rate
// read / (uncached + read + write) is read / input_tokens.
//
// No model key, no network beyond a local fake provider, no reading of the real clock.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import { billedUsage } from "../../../src/adapters/llm/anthropic_usage.js";
import type { LlmEvent, LlmRequest } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { CacheSample } from "../../../src/context/cache_metrics.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import {
	blockStop,
	FakeProvider,
	messageEnd,
	messageStart,
	sseReply,
	textDelta,
	textStart,
} from "../../contract/llm/fake_provider.js";
import { collect, type Harness, openSession } from "../receptionist/support.js";

/** Loaded per test, so the mapper and wiring tests fail on their own assertions. */
const metrics = () => import("../../../src/context/cache_metrics.js");

const isCountValue = (value: unknown): boolean =>
	typeof value === "number" && Number.isInteger(value) && value >= 0;

/** A provider usage record with the cache split (Anthropic field names). */
const WITH_CACHE = {
	input_tokens: 10,
	output_tokens: 7,
	cache_creation_input_tokens: 5,
	cache_read_input_tokens: 100,
};
/** The same without any cache field. */
const WITHOUT_CACHE = { input_tokens: 10, output_tokens: 7 };

describe("1. the Anthropic usage mapper keeps the cache split", () => {
	test("billedUsage: cache read and write are kept beside the totals (input still counts all three)", () => {
		const { usage } = billedUsage(WITH_CACHE);
		expect(usage).toEqual({
			input_tokens: 115,
			output_tokens: 7,
			cache_read_tokens: 100,
			cache_write_tokens: 5,
		});
	});

	test("billedUsage: a record without cache fields maps them to 0, never undefined", () => {
		const { usage } = billedUsage(WITHOUT_CACHE);
		expect(usage).toEqual({
			input_tokens: 10,
			output_tokens: 7,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
		});
		for (const value of Object.values(usage ?? {}))
			expect(isCountValue(value)).toBe(true);
	});

	test("billedUsage: null cache fields (not applicable) map to 0", () => {
		const { usage } = billedUsage({
			...WITHOUT_CACHE,
			cache_creation_input_tokens: null,
			cache_read_input_tokens: null,
		});
		expect(usage).toEqual({
			input_tokens: 10,
			output_tokens: 7,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
		});
	});

	test("billedUsage with server-side fallbacks: every attempt's cache split is summed", () => {
		const attempt = (
			type: string,
			input: number,
			read: number,
			write: number,
		) => ({
			type,
			model: "m",
			input_tokens: input,
			output_tokens: 3,
			cache_creation_input_tokens: write,
			cache_read_input_tokens: read,
		});
		const { usage } = billedUsage({
			...WITH_CACHE,
			iterations: [
				attempt("message", 20, 400, 30),
				attempt("fallback_message", 40, 0, 500),
			],
		});
		expect(usage).toEqual({
			input_tokens: 20 + 400 + 30 + 40 + 0 + 500,
			output_tokens: 6,
			cache_read_tokens: 400,
			cache_write_tokens: 530,
		});
	});

	describe("through the streaming adapter's done event", () => {
		let provider: FakeProvider;
		beforeEach(async () => {
			provider = new FakeProvider();
			await provider.start();
		});
		afterEach(async () => {
			await provider.stop();
		});

		const request: LlmRequest = {
			system: "You are the receptionist.",
			messages: [{ role: "user", text: "Hi" }],
			tools: [],
			max_output_tokens: 200,
		};
		async function doneOf(
			startUsage: Record<string, unknown>,
		): Promise<LlmEvent | undefined> {
			const start = messageStart();
			provider.on(
				sseReply([
					{
						...start,
						message: {
							...(start.message as Record<string, unknown>),
							usage: startUsage,
						},
					},
					textStart(0),
					textDelta(0, "Hello."),
					blockStop(0),
					// The final delta reports output only; its input and cache fields are null.
					...messageEnd("end_turn", 7),
				]),
			);
			const client = new AnthropicLlmClient({
				apiKey: "sk-test-CACHE-METRICS-0000", // gitleaks:allow (fake key, local fake provider)
				model: "claude-opus-5-5",
				timeoutMs: 5000,
				baseURL: provider.baseURL,
				logger: { warn: () => undefined },
			});
			const events: LlmEvent[] = [];
			for await (const event of client.stream(
				request,
				new AbortController().signal,
			))
				events.push(event);
			return events.at(-1);
		}

		test("message_start's cache split survives the final delta's nulls", async () => {
			const done = await doneOf({ ...WITH_CACHE, output_tokens: 1 });
			expect(done?.type).toBe("done");
			expect(done?.type === "done" ? done.usage : undefined).toEqual({
				input_tokens: 115,
				output_tokens: 7,
				cache_read_tokens: 100,
				cache_write_tokens: 5,
			});
		});

		test("a provider that names no cache fields: both are 0", async () => {
			const done = await doneOf({ input_tokens: 10, output_tokens: 1 });
			expect(done?.type).toBe("done");
			expect(done?.type === "done" ? done.usage : undefined).toEqual({
				input_tokens: 10,
				output_tokens: 7,
				cache_read_tokens: 0,
				cache_write_tokens: 0,
			});
		});
	});
});

const sample = (
	input_tokens: number,
	cache_read_tokens: number,
	cache_write_tokens: number,
	output_tokens = 20,
): CacheSample => ({
	input_tokens,
	output_tokens,
	cache_read_tokens,
	cache_write_tokens,
});

describe("2. cacheHitRate", () => {
	test("is cache read over the whole prompt (uncached + read + write)", async () => {
		const { cacheHitRate } = await metrics();
		// uncached 10, read 100, write 5.
		expect(cacheHitRate(sample(115, 100, 5))).toBeCloseTo(100 / 115, 12);
		expect(cacheHitRate(sample(1000, 900, 0))).toBeCloseTo(0.9, 12);
	});

	test("a cold turn (nothing read) is 0; a fully read prompt is 1", async () => {
		const { cacheHitRate } = await metrics();
		expect(cacheHitRate(sample(1000, 0, 800))).toBe(0);
		expect(cacheHitRate(sample(500, 500, 0))).toBe(1);
	});

	test("no prompt tokens at all: null, not NaN or 0", async () => {
		const { cacheHitRate } = await metrics();
		expect(cacheHitRate(sample(0, 0, 0, 0))).toBeNull();
	});
});

describe("3. summarizeCache", () => {
	test("turns, mean and p50 of the per-turn rates, cold turns, token sums", async () => {
		const { summarizeCache } = await metrics();
		const samples = Object.freeze([
			Object.freeze(sample(1000, 0, 800)), // cold: rate 0, uncached 200
			Object.freeze(sample(1000, 800, 100)), // rate 0.8, uncached 100
			Object.freeze(sample(1000, 900, 0)), // rate 0.9, uncached 100
		]);
		const summary = summarizeCache(samples);
		expect(summary.turns).toBe(3);
		expect(summary.hit_rate_mean).toBeCloseTo((0 + 0.8 + 0.9) / 3, 12);
		expect(summary.hit_rate_p50).toBeCloseTo(0.8, 12);
		expect(summary.cold_turns).toBe(1);
		expect(summary.read_tokens).toBe(1700);
		expect(summary.write_tokens).toBe(900);
		expect(summary.uncached_tokens).toBe(400);
	});

	test("p50 is the nearest-rank percentile (as evals/report.ts): the lower middle of an even count", async () => {
		const { summarizeCache } = await metrics();
		const summary = summarizeCache([
			sample(1000, 800, 0),
			sample(1000, 200, 0),
			sample(1000, 600, 0),
			sample(1000, 400, 0),
		]);
		expect(summary.hit_rate_p50).toBeCloseTo(0.4, 12);
		expect(summary.cold_turns).toBe(0);
	});

	test("a turn with no prompt tokens is counted as a turn but not in the rates", async () => {
		const { summarizeCache } = await metrics();
		const summary = summarizeCache([sample(0, 0, 0, 0), sample(1000, 500, 0)]);
		expect(summary.turns).toBe(2);
		expect(summary.hit_rate_mean).toBeCloseTo(0.5, 12);
		expect(summary.hit_rate_p50).toBeCloseTo(0.5, 12);
	});

	test("no samples: zero counts and null rates", async () => {
		const { summarizeCache } = await metrics();
		expect(summarizeCache([])).toEqual({
			turns: 0,
			hit_rate_mean: null,
			hit_rate_p50: null,
			cold_turns: 0,
			read_tokens: 0,
			write_tokens: 0,
			uncached_tokens: 0,
		});
	});

	test("only rate-less turns: null rates", async () => {
		const { summarizeCache } = await metrics();
		const summary = summarizeCache([sample(0, 0, 0, 0)]);
		expect(summary.hit_rate_mean).toBeNull();
		expect(summary.hit_rate_p50).toBeNull();
	});
});

describe("4. the receptionist records each turn's usage on its turn metrics (R-22)", () => {
	let h: Harness | undefined;
	afterEach(async () => {
		await h?.close();
		h = undefined;
	});

	const CALLER_WORDS = "the blue kitchen tiles at my cottage";
	const MODEL_WORDS = "Thanks for calling.";
	const USAGE_1 = {
		input_tokens: 1200,
		output_tokens: 30,
		cache_read_tokens: 1000,
		cache_write_tokens: 150,
	};
	const USAGE_2 = {
		input_tokens: 1300,
		output_tokens: 12,
		cache_read_tokens: 1150,
		cache_write_tokens: 0,
	};
	const twoRequestTurn = () => [
		{
			events: [
				{
					type: "tool_call" as const,
					id: "t1",
					name: "get_business_info",
					arguments: { topic: "hours" },
				},
				{ type: "done" as const, usage: USAGE_1 },
			],
		},
		{
			events: [
				{ type: "text_delta" as const, text: MODEL_WORDS },
				{ type: "done" as const, usage: USAGE_2 },
			],
		},
	];
	const turnEnd = (events: OutputEvent[]) => {
		const end = events.at(-1);
		if (end?.type !== "turn_end") throw new Error("no turn_end");
		return end;
	};

	test("turn_end metrics sum the turn's model requests: input, output, cache read, cache write", async () => {
		h = await openSession({ steps: twoRequestTurn() });
		await collect(h.session.greet());
		const end = turnEnd(
			await collect(
				h.session.handleInput({ kind: "speech", text: CALLER_WORDS }),
			),
		);
		expect(end.metrics.llm_calls).toBe(2);
		expect(end.metrics).toMatchObject({
			input_tokens: 2500,
			output_tokens: 42,
			cache_read_tokens: 2150,
			cache_write_tokens: 150,
		});
		// The call summary holds the same per-turn record.
		const summary = await h.session.end("caller_hangup");
		expect(summary.metrics.at(-1)).toMatchObject({
			cache_read_tokens: 2150,
			cache_write_tokens: 150,
		});
	});

	test("a model that reports no usage, and a turn with no model call: the counts are 0, never undefined", async () => {
		h = await openSession({ steps: [{ events: say(MODEL_WORDS) }] });
		const greeting = turnEnd(await collect(h.session.greet()));
		expect(greeting.metrics.llm_calls).toBe(0);
		const end = turnEnd(
			await collect(
				h.session.handleInput({ kind: "speech", text: CALLER_WORDS }),
			),
		);
		expect(end.metrics.llm_calls).toBe(1);
		for (const m of [greeting.metrics, end.metrics])
			expect(m).toMatchObject({
				input_tokens: 0,
				output_tokens: 0,
				cache_read_tokens: 0,
				cache_write_tokens: 0,
			});
	});

	test("the metric holds only numbers and ids: no prompt, caller or model text", async () => {
		h = await openSession({ steps: twoRequestTurn() });
		await collect(h.session.greet());
		const end = turnEnd(
			await collect(
				h.session.handleInput({ kind: "speech", text: CALLER_WORDS }),
			),
		);
		expect(Object.keys(end.metrics)).toEqual(
			expect.arrayContaining(["cache_read_tokens", "cache_write_tokens"]),
		);
		for (const value of Object.values(end.metrics))
			expect(value === null || typeof value === "number").toBe(true);
		expect(typeof end.turn_id).toBe("string");
		const system = h.scripted.requests[0]?.system ?? "";
		expect(system.length).toBeGreaterThan(0);
		const text = JSON.stringify(end.metrics);
		for (const words of [CALLER_WORDS, MODEL_WORDS, system.slice(0, 40)])
			expect(text).not.toContain(words);
	});
});
