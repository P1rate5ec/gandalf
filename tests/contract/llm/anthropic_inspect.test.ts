/**
 * Amendment K2 (wave 2 task 7) applied to the model client adapter: the API key is
 * not reachable through util.inspect at any depth. Constructed as in
 * anthropic_contract.test.ts; no request is made.
 */
import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";

const API_KEY = "sk-test-INSPECT-LLM-KEY-4c81e"; // gitleaks:allow (fake key for leak assertions)

describe("AnthropicLlmClient hardening (K2)", () => {
	test("util.inspect of the client, at any depth and with hidden fields, never shows the key", () => {
		const client = new AnthropicLlmClient({
			apiKey: API_KEY,
			model: "test-model",
			timeoutMs: 5000,
			baseURL: "http://127.0.0.1:1",
		});
		expect(inspect(client)).not.toContain(API_KEY);
		expect(inspect(client, { depth: null, showHidden: true })).not.toContain(
			API_KEY,
		);
		expect(JSON.stringify(client)).not.toContain(API_KEY);
	});
});
