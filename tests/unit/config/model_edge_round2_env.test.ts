/**
 * Model edge, fix round 2 (re-review of 3a83231, the Info item): a receptionist effort above
 * `high` asks for a 64,000-token reasoning allowance, which cannot finish inside the default
 * 8,000 ms whole-call deadline of a phone turn. At configuration load (loadEnv, and the factory
 * handed a partial Env) such an effort is refused unless LLM_TIMEOUT_MS is at least the time
 * the SDK itself assumes that allowance takes: 128,000 output tokens an hour
 * (@anthropic-ai/sdk calculateNonstreamingTimeout; the reference: "TS scales the default up to
 * 60 min for large max_tokens"), so 64,000 tokens = 1,800,000 ms. The message names LLM_EFFORT
 * and LLM_TIMEOUT_MS and echoes no value. The reply check's rule is unchanged.
 */
import { describe, expect, test } from "vitest";
import { createLlmClient } from "../../../src/adapters/llm/factory.js";
import {
	LONG_EFFORT_MIN_TIMEOUT_MS,
	REASONING_ALLOWANCE_BY_EFFORT,
} from "../../../src/adapters/llm/port.js";
import { createReplyJudge } from "../../../src/adapters/reply_judge/factory.js";
import { type Env, loadEnv } from "../../../src/config/env.js";

const KEY = "k-ROUND2-ENV-SECRET"; // gitleaks:allow (fake key for leak assertions)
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

describe("a receptionist effort above high needs a whole-call deadline that can hold it", () => {
	test("the threshold is the 64,000-token allowance at the SDK's 128,000 tokens an hour", () => {
		expect(REASONING_ALLOWANCE_BY_EFFORT.xhigh).toBe(64_000);
		expect(REASONING_ALLOWANCE_BY_EFFORT.max).toBe(64_000);
		expect(LONG_EFFORT_MIN_TIMEOUT_MS).toBe((64_000 * 3_600_000) / 128_000);
		expect(LONG_EFFORT_MIN_TIMEOUT_MS).toBe(1_800_000);
	});

	test.each(["xhigh", "max"])(
		"LLM_EFFORT=%s with the default LLM_TIMEOUT_MS (8000) is refused by loadEnv, naming both variables",
		(effort) => {
			const message = thrown(() => loadEnv({ ...base, LLM_EFFORT: effort }));
			expect(message).toContain("LLM_EFFORT");
			expect(message).toContain("LLM_TIMEOUT_MS");
			expect(message).not.toContain(KEY);
			expect(message).not.toContain("claude-opus-5-5");
		},
	);

	test.each(["xhigh", "max"])(
		"LLM_EFFORT=%s one millisecond short of the threshold is refused",
		(effort) => {
			const message = thrown(() =>
				loadEnv({
					...base,
					LLM_EFFORT: effort,
					LLM_TIMEOUT_MS: String(LONG_EFFORT_MIN_TIMEOUT_MS - 1),
				}),
			);
			expect(message).toContain("LLM_TIMEOUT_MS");
		},
	);

	test.each(["xhigh", "max"])(
		"LLM_EFFORT=%s at the threshold loads",
		(effort) => {
			const env = loadEnv({
				...base,
				LLM_EFFORT: effort,
				LLM_TIMEOUT_MS: String(LONG_EFFORT_MIN_TIMEOUT_MS),
			});
			expect(env.LLM_EFFORT).toBe(effort);
		},
	);

	test.each(["low", "medium", "high"])(
		"LLM_EFFORT=%s loads with the default LLM_TIMEOUT_MS",
		(effort) => {
			expect(loadEnv({ ...base, LLM_EFFORT: effort }).LLM_EFFORT).toBe(effort);
		},
	);

	test("a factory handed a partial Env refuses xhigh under a short deadline, naming both variables", () => {
		const partial = {
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "claude-opus-5-5",
			LLM_TIMEOUT_MS: 8000,
			LLM_EFFORT: "xhigh",
		} as unknown as Env;
		const message = thrown(() => createLlmClient(partial, quiet));
		expect(message).toContain("LLM_EFFORT");
		expect(message).toContain("LLM_TIMEOUT_MS");
		expect(message).not.toContain(KEY);
		expect(
			createLlmClient(
				{ ...partial, LLM_TIMEOUT_MS: LONG_EFFORT_MIN_TIMEOUT_MS } as Env,
				quiet,
			),
		).toBeDefined();
	});

	test("a factory handed a partial Env with no LLM_TIMEOUT_MS refuses max (the default 8000 applies)", () => {
		const partial = {
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "claude-opus-5-5",
			LLM_EFFORT: "max",
		} as unknown as Env;
		expect(thrown(() => createLlmClient(partial, quiet))).toContain(
			"LLM_TIMEOUT_MS",
		);
	});

	test("the reply check's rule is unchanged: its own three efforts, whatever LLM_TIMEOUT_MS is", () => {
		expect(
			loadEnv({ ...base, REPLY_JUDGE_EFFORT: "high" }).REPLY_JUDGE_EFFORT,
		).toBe("high");
		const message = thrown(() =>
			loadEnv({
				...base,
				REPLY_JUDGE_EFFORT: "xhigh",
				LLM_TIMEOUT_MS: String(LONG_EFFORT_MIN_TIMEOUT_MS),
			}),
		);
		expect(message).toContain("REPLY_JUDGE_EFFORT");
		expect(message).not.toContain("LLM_TIMEOUT_MS");
		const partial = {
			LLM_PROVIDER: "anthropic",
			ANTHROPIC_API_KEY: KEY,
			LLM_MODEL: "claude-opus-5-5",
			REPLY_JUDGE_TIMEOUT_MS: 1500,
			REPLY_JUDGE_EFFORT: "high",
			LLM_EFFORT: "xhigh",
		} as unknown as Env;
		// The reply check's adapter is not affected by the receptionist's effort.
		expect(createReplyJudge(partial, quiet)).toBeDefined();
	});
});
