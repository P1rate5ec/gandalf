/**
 * Model edge, fix round 1, the reply check (review of 486a911: MR-1, MR-5, MR-8, MR-9, MR-13).
 * The reviewer's judge probes (its review_probes_judge.test.ts) are adopted inverted. Proven
 * against a local fake provider only.
 */
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { ModelEffort } from "../../../src/adapters/llm/port.js";
import { AnthropicReplyJudge } from "../../../src/adapters/reply_judge/anthropic.js";
import type {
	ReplyJudgement,
	ReplyJudgeUsage,
} from "../../../src/adapters/reply_judge/port.js";
import { FakeProvider, type Handler } from "../llm/fake_provider.js";

const KEY = "sk-test-JUDGE-ROUND1"; // gitleaks:allow (fake key)

let provider: FakeProvider;
beforeEach(async () => {
	provider = new FakeProvider();
	await provider.start();
});
afterEach(async () => {
	await provider.stop();
});

const json =
	(body: unknown, status = 200): Handler =>
	(_req, res: ServerResponse) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(JSON.stringify(body));
	};
const message = (
	text: string,
	stop_reason = "end_turn",
	usage: Record<string, unknown> = { input_tokens: 40, output_tokens: 30 },
) => ({
	id: "m",
	type: "message",
	role: "assistant",
	model: "claude-haiku-5-5",
	content: [
		{ type: "thinking", thinking: "", signature: "S" },
		{ type: "text", text },
	],
	stop_reason,
	stop_sequence: stop_reason === "stop_sequence" ? "###" : null,
	usage,
});
const judge = (model = "claude-haiku-5-5", effort?: ModelEffort) =>
	new AnthropicReplyJudge({
		apiKey: KEY,
		model,
		timeoutMs: 5000,
		baseURL: provider.baseURL,
		...(effort === undefined ? {} : { effort }),
		logger: { warn: () => undefined },
	});
const input = { read_back: "Tuesday at ten?", reply: "Yes." };
const ask = (
	j = judge(),
	observer?: { usage(u: ReplyJudgeUsage): void },
): Promise<ReplyJudgement> =>
	j.judge(input, new AbortController().signal, observer);
const BAD = { verdict: "unclear", failed: true, failure_kind: "bad_answer" };
const body = () => provider.seen[0]?.body ?? {};

describe("MR-1 a stop the request could not produce is not clean", () => {
	test("stop_sequence (no stop sequences are sent) with a valid verdict: a bad answer", async () => {
		provider.on(json(message('{"verdict":"agreed"}', "stop_sequence")));
		expect(await ask()).toEqual(BAD);
		expect("stop_sequences" in body()).toBe(false);
	});

	test("end_turn with the same verdict still counts", async () => {
		provider.on(json(message('{"verdict":"agreed"}')));
		expect(await ask()).toEqual({ verdict: "agreed", failed: false });
	});

	test.each(["max_tokens", "refusal", "pause_turn", "tool_use", "weird"])(
		"sound (reviewer's probe): a valid verdict with stop %s is cannot tell",
		async (stop) => {
			provider.on(json(message('{"verdict":"agreed"}', stop)));
			expect(await ask()).toMatchObject({ verdict: "unclear", failed: true });
		},
	);
});

describe("MR-8 a verdict counts only in its canonical form", () => {
	test("a duplicate key (the last would win in JSON.parse): a bad answer", async () => {
		provider.on(json(message('{"verdict":"declined","verdict":"agreed"}')));
		expect(await ask()).toEqual(BAD);
	});

	test.each([
		['{"verdict":"\\u0061greed"}'],
		['{"verdict":"agreed","verdict":"agreed"}'],
		['{"verdict" :"agreed"}x'],
	])("non-canonical %s: a bad answer", async (text) => {
		provider.on(json(message(text)));
		expect(await ask()).toEqual(BAD);
	});

	test.each([['{"verdict":"agreed"}'], ['{ "verdict": "agreed" }\n']])(
		"the canonical object, with or without whitespace between tokens: %j counts",
		async (text) => {
			provider.on(json(message(text)));
			expect(await ask()).toEqual({ verdict: "agreed", failed: false });
		},
	);

	test.each([
		['{"verdict":"agreed","x":1}'],
		['{"Verdict":"agreed"}'],
		['{"verdict":"Agreed"}'],
		['{"verdict":["agreed"]}'],
		['[{"verdict":"agreed"}]'],
		['{"verdict":{"verdict":"agreed"}}'],
		['{"verdict":"agreed"}{"verdict":"agreed"}'],
		['Sure: {"verdict":"agreed"}'],
		['{"verdict":"agreed","__proto__":{}}'],
		["agreed"],
	])("sound (reviewer's probe): %s is cannot tell", async (text) => {
		provider.on(json(message(text)));
		expect(await ask()).toMatchObject({ verdict: "unclear", failed: true });
	});
});

describe("MR-9 the reply check's max_tokens follows its effort", () => {
	test.each([
		["low", 1024],
		["medium", 16_000],
		["high", 16_000],
	] as const)(
		"effort %s: max_tokens %i (non-streaming stays at or under 16,000)",
		async (effort, expected) => {
			provider.on(json(message('{"verdict":"agreed"}')));
			await ask(judge("claude-opus-5-5", effort));
			expect(body().max_tokens).toBe(expected);
			expect(body().output_config).toMatchObject({ effort });
		},
	);

	test.each(["xhigh", "max"] as const)(
		"effort %s is refused at construction (it needs a streamed request), naming the setting only",
		(effort) => {
			expect(() => judge("claude-opus-5-5", effort)).toThrow(
				/reply check effort must be one of low, medium, high/,
			);
		},
	);
});

describe("MR-5 the reply check reports the usage it was billed", () => {
	test("every attempt's usage, and whether a fallback served it, reach the observer", async () => {
		provider.on(
			json(
				message('{"verdict":"agreed"}', "end_turn", {
					input_tokens: 40,
					output_tokens: 30,
					iterations: [
						{ type: "message", input_tokens: 40, output_tokens: 500 },
						{ type: "fallback_message", input_tokens: 40, output_tokens: 30 },
					],
				}),
			),
		);
		const seen: ReplyJudgeUsage[] = [];
		expect(
			await ask(judge("claude-opus-5-5"), { usage: (u) => seen.push(u) }),
		).toEqual({
			verdict: "agreed",
			failed: false,
		});
		// Superseded in fix round 2 (MR2-1): the report also names the serving model (here the
		// fixture's response model).
		expect(seen).toEqual([
			{
				input_tokens: 80,
				output_tokens: 530,
				served_by_fallback: true,
				served_model: "claude-haiku-5-5",
			},
		]);
	});

	test("a bad answer still reports its usage (it was billed)", async () => {
		provider.on(
			json(
				message("", "refusal", {
					input_tokens: 40,
					output_tokens: 7,
					cache_read_input_tokens: 10,
				}),
			),
		);
		const seen: ReplyJudgeUsage[] = [];
		expect(await ask(judge(), { usage: (u) => seen.push(u) })).toEqual(BAD);
		expect(seen).toEqual([
			{ input_tokens: 50, output_tokens: 7, served_by_fallback: false },
		]);
	});

	test("no response body (an HTTP error): nothing is reported", async () => {
		provider.on(
			json({ type: "error", error: { type: "api_error", message: "x" } }, 500),
		);
		const seen: ReplyJudgeUsage[] = [];
		expect(await ask(judge(), { usage: (u) => seen.push(u) })).toMatchObject({
			failure_kind: "provider_error",
		});
		expect(seen).toEqual([]);
	});
});

describe("MR-13 the current ids the repository names", () => {
	test.each(["claude-fable-5-2", "claude-opus-5"])(
		"%s: thinking, effort and the verdict schema, with fallbacks",
		async (model) => {
			provider.on(json(message('{"verdict":"agreed"}')));
			await ask(judge(model));
			expect(body().thinking).toEqual({ type: "adaptive" });
			expect(body().output_config).toMatchObject({
				effort: "low",
				format: { type: "json_schema" },
			});
			expect(body().fallbacks).toBe("default");
		},
	);
});
