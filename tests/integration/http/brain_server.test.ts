import { describe, expect, test } from "vitest";
import { brainStartupProblem } from "../../../src/cli/brain_server.js";
import { loadEnv } from "../../../src/config/env.js";

const base = {
	BRAIN_API_TOKEN: "t".repeat(32),
	ADMIN_PASSWORD: "p".repeat(16),
};

describe("pnpm brain startup", () => {
	test("refuses the scripted or unset provider with a clear message", () => {
		for (const env of [
			loadEnv(base),
			loadEnv({ ...base, LLM_PROVIDER: "scripted" }),
		]) {
			const problem = brainStartupProblem(env);
			expect(problem).toContain("real model provider");
			expect(problem).toContain("tests and the simulator");
		}
	});

	test("a real provider with its key and model is accepted, and no key is printed", () => {
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: "sk-test-key-not-real",
			LLM_MODEL: "some-model",
		});
		expect(brainStartupProblem(env)).toBeUndefined();
	});

	test("a missing model name is named", () => {
		const env = loadEnv({
			...base,
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: "sk-test-key-not-real",
		});
		const problem = brainStartupProblem(env);
		expect(problem).toContain("LLM_MODEL");
		expect(problem).not.toContain("sk-test-key-not-real");
	});
});
