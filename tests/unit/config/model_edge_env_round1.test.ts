/**
 * Model edge, fix round 1 (the implementer's item 7, and MR-9's consequence for the reply check):
 * an effort the configured model's request cannot carry is refused when the configuration is
 * loaded, naming the variable and never echoing a value. Every model in the capability table
 * accepts all five efforts (the reference); the reply check is one non-streamed request, and the
 * reference says a request above about 16,000 output tokens must stream, so its xhigh and max
 * (which need 64,000) are refused for every model.
 */
import { describe, expect, test } from "vitest";
import {
	effortsOf,
	knownModelIds,
} from "../../../src/adapters/llm/anthropic_models.js";
import { createLlmClient } from "../../../src/adapters/llm/factory.js";
import { MODEL_EFFORTS } from "../../../src/adapters/llm/port.js";
import { createReplyJudge } from "../../../src/adapters/reply_judge/factory.js";
import { type Env, loadEnv } from "../../../src/config/env.js";

const KEY = "k-ROUND1-ENV-SECRET"; // gitleaks:allow (fake key for leak assertions)
const base = {
	BRAIN_API_TOKEN: "t".repeat(32),
	LLM_PROVIDER: "anthropic",
	ANTHROPIC_API_KEY: KEY,
	LLM_MODEL: "claude-opus-5-5",
};
const quiet = { logger: { warn: () => undefined } };

function thrown(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return String((error as Error).message);
	}
	throw new Error("expected a throw");
}

describe("item 7: effort checked against the model at configuration load", () => {
	test("every model in the table accepts all five efforts, as the reference says", () => {
		expect(knownModelIds().sort()).toEqual(
			[
				"claude-fable-5-2",
				"claude-haiku-5-5",
				"claude-opus-5",
				"claude-opus-5-5",
				"claude-sonnet-5-5",
			].sort(),
		);
		for (const model of knownModelIds())
			expect(effortsOf(model)).toEqual([...MODEL_EFFORTS]);
	});

	test.each(["xhigh", "max"])(
		"REPLY_JUDGE_EFFORT=%s is refused by loadEnv, by name, echoing neither the key nor the model",
		(effort) => {
			const message = thrown(() =>
				loadEnv({ ...base, REPLY_JUDGE_EFFORT: effort }),
			);
			expect(message).toContain("REPLY_JUDGE_EFFORT");
			expect(message).not.toContain(KEY);
			expect(message).not.toContain("claude-opus-5-5");
		},
	);

	test.each(["low", "medium", "high"])(
		"REPLY_JUDGE_EFFORT=%s loads",
		(effort) => {
			expect(
				loadEnv({ ...base, REPLY_JUDGE_EFFORT: effort }).REPLY_JUDGE_EFFORT,
			).toBe(effort);
		},
	);

	test("LLM_EFFORT=max loads for a table model (the receptionist streams)", () => {
		// Superseded in fix round 2 (the Info item): an effort above high also needs
		// LLM_TIMEOUT_MS of at least 1,800,000 (model_edge_round2_env.test.ts).
		expect(
			loadEnv({ ...base, LLM_EFFORT: "max", LLM_TIMEOUT_MS: "1800000" })
				.LLM_EFFORT,
		).toBe("max");
	});

	test("a factory handed a partial Env refuses the reply check's xhigh by name too", () => {
		const partial = {
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "claude-sonnet-5-5",
			REPLY_JUDGE_TIMEOUT_MS: 1500,
			REPLY_JUDGE_EFFORT: "xhigh",
		} as unknown as Env;
		const message = thrown(() => createReplyJudge(partial, quiet));
		expect(message).toContain("REPLY_JUDGE_EFFORT");
		expect(message).not.toContain(KEY);
		// The receptionist's own adapter is not affected by the reply check's setting.
		expect(
			createLlmClient({ ...partial, LLM_TIMEOUT_MS: 8000 } as Env, quiet),
		).toBeDefined();
	});
});
