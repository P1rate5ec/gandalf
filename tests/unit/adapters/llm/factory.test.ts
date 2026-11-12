import { describe, expect, test } from "vitest";
import { AnthropicLlmClient } from "../../../../src/adapters/llm/anthropic.js";
import { createLlmClient } from "../../../../src/adapters/llm/factory.js";
import { loadEnv } from "../../../../src/config/env.js";

const base = {
	BRAIN_API_TOKEN: "t".repeat(32),
	ADMIN_PASSWORD: "p".repeat(16),
};

describe("createLlmClient", () => {
	test("scripted is refused with a clear error", () => {
		const env = loadEnv({ ...base, LLM_PROVIDER: "scripted" });
		expect(() => createLlmClient(env)).toThrow(/scripted.*script/i);
	});

	test("a key alone selects nothing: the default provider is still scripted and refused", () => {
		const env = loadEnv({
			...base,
			ANTHROPIC_API_KEY: "k-123",
			LLM_MODEL: "m",
		});
		expect(() => createLlmClient(env)).toThrow(/scripted/i);
	});

	test("anthropic without a model is refused, naming the variable", () => {
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: "k-123",
		});
		expect(() => createLlmClient(env)).toThrow(/LLM_MODEL/);
	});

	test("anthropic with key and model builds the real adapter without leaking the key", () => {
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: "k-SECRETKEY",
			LLM_MODEL: "m",
		});
		const client = createLlmClient(env);
		expect(client).toBeInstanceOf(AnthropicLlmClient);
		expect(JSON.stringify(client)).not.toContain("SECRETKEY");
	});
});
