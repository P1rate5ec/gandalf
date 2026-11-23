/**
 * Model-edge configuration (ME-2, ME-9, ME-10): effort and the refusal fallback are
 * configuration with documented defaults, reach both adapters through the factories and through
 * resolveLiveModel, and a model id with surrounding whitespace is refused (D-031, RE-2). Wire
 * shapes are observed against the local fake provider (the SDK reads ANTHROPIC_BASE_URL).
 */
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createLlmClient } from "../../../src/adapters/llm/factory.js";
import { createReplyJudge } from "../../../src/adapters/reply_judge/factory.js";
import { resolveLiveModel } from "../../../src/cli/live_model.js";
import { type Env, loadEnv } from "../../../src/config/env.js";
import {
	FakeProvider,
	messageEnd,
	messageStart,
	sseReply,
} from "../../contract/llm/fake_provider.js";

const KEY = "k-MODEL-EDGE-ENV-SECRET"; // gitleaks:allow (fake key for leak assertions)
const base = { BRAIN_API_TOKEN: "t".repeat(32) };
const anthropic = {
	...base,
	LLM_PROVIDER: "anthropic",
	ANTHROPIC_API_KEY: KEY,
	LLM_MODEL: "claude-opus-5-5",
};
const quiet = { logger: { warn: () => undefined } };

let provider: FakeProvider;
beforeEach(async () => {
	provider = new FakeProvider();
	await provider.start();
	vi.stubEnv("ANTHROPIC_BASE_URL", provider.baseURL);
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await provider.stop();
});

function thrown(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return String((error as Error).message);
	}
	throw new Error("expected a throw");
}

describe("ME-2 / ME-10 the settings in the environment", () => {
	test("defaults: effort low for both, refusal fallbacks on", () => {
		const env = loadEnv(base);
		expect(env.LLM_EFFORT).toBe("low");
		expect(env.REPLY_JUDGE_EFFORT).toBe("low");
		expect(env.LLM_REFUSAL_FALLBACKS).toBe(true);
	});

	test("each is read, and a bad value is refused by name without echoing it", () => {
		const env = loadEnv({
			...base,
			LLM_EFFORT: "medium",
			REPLY_JUDGE_EFFORT: "high",
			LLM_REFUSAL_FALLBACKS: "off",
		});
		expect([
			env.LLM_EFFORT,
			env.REPLY_JUDGE_EFFORT,
			env.LLM_REFUSAL_FALLBACKS,
		]).toEqual(["medium", "high", false]);
		expect(
			loadEnv({ ...base, LLM_REFUSAL_FALLBACKS: "on" }).LLM_REFUSAL_FALLBACKS,
		).toBe(true);
		for (const [name, value] of [
			["LLM_EFFORT", "turbo-VALUE"],
			["REPLY_JUDGE_EFFORT", "none-VALUE"],
			["LLM_REFUSAL_FALLBACKS", "maybe-VALUE"],
		] as const) {
			const message = thrown(() => loadEnv({ ...base, [name]: value }));
			expect(message).toContain(name);
			expect(message).not.toContain("VALUE");
		}
	});

	test.each(["LLM_MODEL", "REPLY_JUDGE_MODEL"])(
		"%s with surrounding whitespace is refused by name",
		(name) => {
			const message = thrown(() =>
				loadEnv({ ...base, [name]: " claude-opus-5-5 " }),
			);
			expect(message).toContain(name);
			expect(message).not.toContain("claude-opus-5-5");
		},
	);
});

describe("the factories pass the settings through", () => {
	test("createLlmClient: effort and fallbacks from the environment reach the wire", async () => {
		provider.on(sseReply([messageStart(), ...messageEnd("end_turn")]));
		const client = createLlmClient(
			loadEnv({
				...anthropic,
				LLM_EFFORT: "medium",
				LLM_REFUSAL_FALLBACKS: "off",
			}),
			quiet,
		);
		for await (const _ of client.stream(
			{
				system: "s",
				messages: [{ role: "user", text: "Hi" }],
				tools: [],
				max_output_tokens: 400,
			},
			new AbortController().signal,
		)) {
			// drain
		}
		const body = provider.seen[0]?.body ?? {};
		expect(body.output_config).toEqual({ effort: "medium" });
		expect(Object.hasOwn(body, "fallbacks")).toBe(false);
		expect(JSON.stringify(client)).not.toContain(KEY);
	});

	test("createReplyJudge: its own effort, and the shared fallback setting", async () => {
		provider.on((_req, res: ServerResponse) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					id: "m",
					type: "message",
					role: "assistant",
					model: "claude-opus-5-5",
					content: [{ type: "text", text: '{"verdict":"agreed"}' }],
					stop_reason: "end_turn",
					stop_sequence: null,
					usage: { input_tokens: 3, output_tokens: 1 },
				}),
			);
		});
		const judge = createReplyJudge(
			loadEnv({
				...anthropic,
				LLM_EFFORT: "high",
				REPLY_JUDGE_EFFORT: "medium",
			}),
			quiet,
		);
		expect(
			await judge.judge(
				{ read_back: "r", reply: "yes" },
				new AbortController().signal,
			),
		).toEqual({ verdict: "agreed", failed: false });
		const body = provider.seen[0]?.body ?? {};
		expect((body.output_config as { effort?: unknown }).effort).toBe("medium");
		// The reply judge is Haiku unless REPLY_JUDGE_MODEL is set. Haiku has no
		// server-side fallback, so the shared fallback switch sends nothing.
		expect(body.model).toBe("claude-haiku-5-5");
		expect(Object.hasOwn(body, "fallbacks")).toBe(false);
	});

	test("a partial Env without the new fields (as resolveLiveModel once built) gets the defaults", async () => {
		provider.on(sseReply([messageStart(), ...messageEnd("end_turn")]));
		const partial = {
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "claude-sonnet-5-5",
			LLM_TIMEOUT_MS: 8000,
		} as unknown as Env;
		const client = createLlmClient(partial, quiet);
		expect(client).toBeDefined();
		expect(JSON.parse(JSON.stringify(client))).toMatchObject({
			effort: "low",
			refusal_fallbacks: true,
		});
	});

	test("a factory refuses a bad setting it is handed directly, naming the variable only", () => {
		for (const env of [
			{ LLM_EFFORT: "turbo-VALUE" },
			{ LLM_REFUSAL_FALLBACKS: "maybe-VALUE" },
			{ LLM_MODEL: " padded-VALUE " },
		]) {
			const partial = {
				LLM_PROVIDER: "anthropic",
				ANTHROPIC_API_KEY: KEY,
				LLM_MODEL: "claude-sonnet-5-5",
				LLM_TIMEOUT_MS: 8000,
				...env,
			} as unknown as Env;
			const message = thrown(() => createLlmClient(partial, quiet));
			expect(message).toContain(Object.keys(env)[0]);
			expect(message).not.toContain("VALUE");
		}
	});
});

describe("resolveLiveModel passes the settings through", () => {
	test("LLM_EFFORT, REPLY_JUDGE_EFFORT and LLM_REFUSAL_FALLBACKS reach both adapters", () => {
		const live = resolveLiveModel({
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "claude-opus-5-5",
			LLM_EFFORT: "high",
			REPLY_JUDGE_EFFORT: "medium",
			LLM_REFUSAL_FALLBACKS: "off",
		});
		expect(live.ok).toBe(true);
		if (!live.ok) return;
		expect(JSON.parse(JSON.stringify(live.client))).toMatchObject({
			effort: "high",
			refusal_fallbacks: false,
		});
		expect(JSON.parse(JSON.stringify(live.reply_judge))).toMatchObject({
			effort: "medium",
			refusal_fallbacks: false,
		});
	});
});
