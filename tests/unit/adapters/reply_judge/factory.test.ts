/**
 * createReplyJudge: chosen from explicit configuration, like createLlmClient. The
 * model and the timeout are observed on the wire, against the local fake provider
 * (the SDK reads ANTHROPIC_BASE_URL when no baseURL is passed).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AnthropicReplyJudge } from "../../../../src/adapters/reply_judge/anthropic.js";
import { createReplyJudge } from "../../../../src/adapters/reply_judge/factory.js";
import { type Env, loadEnv } from "../../../../src/config/env.js";
import { FakeProvider } from "../../../contract/llm/fake_provider.js";

const KEY = "k-JUDGE-FACTORY-SECRET"; // gitleaks:allow (fake key for leak assertions)
const base = { BRAIN_API_TOKEN: "t".repeat(32) };
const INPUT = { read_back: "Tuesday at ten. Is that right?", reply: "fine" };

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

function answerAgreed(): void {
	provider.on((_req, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(
			JSON.stringify({
				id: "msg_f",
				type: "message",
				role: "assistant",
				model: "x",
				content: [{ type: "text", text: "agreed" }],
				stop_reason: "end_turn",
				stop_sequence: null,
				usage: { input_tokens: 3, output_tokens: 1 },
			}),
		);
	});
}

function thrown(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return String((error as Error).message);
	}
	throw new Error("expected createReplyJudge to throw");
}

describe("createReplyJudge", () => {
	test("scripted is refused with a clear error", () => {
		const env = loadEnv({ ...base, LLM_PROVIDER: "scripted" });
		expect(() => createReplyJudge(env)).toThrow(/scripted/i);
	});

	test("a key alone selects nothing: the default provider is scripted and refused", () => {
		const env = loadEnv({ ...base, ANTHROPIC_API_KEY: KEY, LLM_MODEL: "m" });
		expect(() => createReplyJudge(env)).toThrow(/scripted/i);
	});

	test("anthropic without a key is refused, naming ANTHROPIC_API_KEY and echoing no value", () => {
		const env = {
			...loadEnv(base),
			LLM_PROVIDER: "anthropic",
			LLM_MODEL: "model-VALUE-xyz",
		} as unknown as Env;
		const message = thrown(() => createReplyJudge(env));
		expect(message).toContain("ANTHROPIC_API_KEY");
		expect(message).not.toContain("model-VALUE-xyz");
	});

	test("the reply judge has its own default and does not need LLM_MODEL", () => {
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
		});
		const judge = createReplyJudge(env);
		expect(judge).toBeInstanceOf(AnthropicReplyJudge);
		expect(JSON.stringify(judge)).not.toContain(KEY);
	});

	test("the default judge is Haiku, not the dialogue model", async () => {
		provider.on((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					id: "msg_f",
					type: "message",
					role: "assistant",
					model: "claude-haiku-5-5",
					content: [{ type: "text", text: '{"verdict":"agreed"}' }],
					stop_reason: "end_turn",
					stop_sequence: null,
					usage: { input_tokens: 3, output_tokens: 1 },
				}),
			);
		});
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "main-model",
		});
		const judge = createReplyJudge(env);
		expect(judge).toBeInstanceOf(AnthropicReplyJudge);
		expect(
			await judge.judge(INPUT, new AbortController().signal),
		).toStrictEqual({
			verdict: "agreed",
			failed: false,
		});
		expect(provider.seen[0]?.body.model).toBe("claude-haiku-5-5");
	});

	test("REPLY_JUDGE_MODEL wins over LLM_MODEL when set", async () => {
		answerAgreed();
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "main-model",
			REPLY_JUDGE_MODEL: "judge-model",
		});
		await createReplyJudge(env).judge(INPUT, new AbortController().signal);
		expect(provider.seen[0]?.body.model).toBe("judge-model");
	});

	test("the timeout is REPLY_JUDGE_TIMEOUT_MS, not LLM_TIMEOUT_MS", async () => {
		provider.on(() => undefined); // the provider never answers
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "main-model",
			// Ten minutes: far past any test timeout, so only the judge's own value can end it.
			LLM_TIMEOUT_MS: "600000",
			REPLY_JUDGE_TIMEOUT_MS: "200",
		});
		// The timers the judge arms, recorded on the way through (they still run for real).
		const delays: unknown[] = [];
		const realSetTimeout = globalThis.setTimeout;
		const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
			...args: Parameters<typeof setTimeout>
		) => {
			delays.push(args[1]);
			return realSetTimeout(...args);
		}) as typeof setTimeout);
		try {
			const judged = createReplyJudge(env).judge(
				INPUT,
				new AbortController().signal,
			);
			// The whole-judgement deadline is armed before the request goes out.
			expect(delays).toContain(200);
			expect(delays).not.toContain(600_000);
			expect(await judged).toEqual({
				verdict: "unclear",
				failed: true,
				failure_kind: "timeout",
			});
			expect(delays).not.toContain(600_000);
		} finally {
			spy.mockRestore();
		}
	});

	test("the built judge does not serialize the key", () => {
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "m",
		});
		expect(JSON.stringify(createReplyJudge(env))).not.toContain(KEY);
	});
});
