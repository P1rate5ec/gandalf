import { describe, expect, test } from "vitest";
import { EVAL_DEFAULT_MODELS } from "../../../src/config/env.js";
import { Budget } from "../../../src/evals/budget.js";
import { SpendRefused } from "../../../src/evals/ports.js";
import {
	costOfUsage,
	loadPrices,
	missingPrices,
	type PriceTable,
	worstCaseUsd,
} from "../../../src/evals/pricing.js";

const prices = loadPrices();

const usage = (
	model: string,
	input: number,
	output: number,
	cache_creation = 0,
	cache_read = 0,
) => ({
	model,
	input_tokens: input,
	output_tokens: output,
	cache_creation_input_tokens: cache_creation,
	cache_read_input_tokens: cache_read,
});

describe("the price table (evals/model_prices.yaml)", () => {
	test("is one dated, sourced file that prices both default models", () => {
		expect(prices.taken).toBe("2026-11-16");
		expect(prices.source).toMatch(/claude-api skill/);
		expect(
			missingPrices(prices, [
				EVAL_DEFAULT_MODELS.caller,
				EVAL_DEFAULT_MODELS.judge,
			]),
		).toEqual([]);
	});

	test("a model it does not list is reported missing, never priced at zero", () => {
		expect(missingPrices(prices, ["claude-opus-5-5", "made-up-model"])).toEqual(
			["made-up-model"],
		);
		expect(() => costOfUsage(prices, usage("made-up-model", 1, 1))).toThrow(
			/no price/,
		);
		expect(() =>
			worstCaseUsd(prices, {
				model: "made-up-model",
				max_input_tokens: 1,
				max_output_tokens: 1,
			}),
		).toThrow(/no price/);
	});

	test("cost counts uncached input, cache writes, cache reads and output at their own rates", () => {
		// Opus 5.5: $4 in, $20 out, $5 cache write, $0.20 cache read, per million tokens.
		const usd = costOfUsage(
			prices,
			usage("claude-opus-5-5", 1_000_000, 100_000, 200_000, 500_000),
		);
		expect(usd).toBeCloseTo(4 + 2 + 1 + 0.1, 10);
	});

	test("Haiku 5.5 switches to its long-prompt rate card above 100K prompt tokens", () => {
		const short = costOfUsage(prices, usage("claude-haiku-5-5", 100_000, 0));
		const long = costOfUsage(prices, usage("claude-haiku-5-5", 100_001, 0));
		expect(short).toBeCloseTo(0.01, 10);
		expect(long).toBeCloseTo((100_001 * 0.5) / 1e6, 10);
		// Cached tokens count toward the prompt length that picks the card.
		const mixed = costOfUsage(
			prices,
			usage("claude-haiku-5-5", 50_000, 0, 0, 60_000),
		);
		expect(mixed).toBeCloseTo((50_000 * 0.5 + 60_000 * 0.05) / 1e6, 10);
	});

	test("the worst case prices every prompt token at the dearer of input and cache write, and all of max_tokens as output", () => {
		expect(
			worstCaseUsd(prices, {
				model: "claude-opus-5-5",
				max_input_tokens: 1_000_000,
				max_output_tokens: 1_000_000,
			}),
		).toBeCloseTo(5 + 20, 10);
	});
});

describe("Budget", () => {
	const table: PriceTable = {
		taken: "2026-11-16",
		source: "test",
		models: {
			m: { input: 1, output: 10, cache_write_5m: 2, cache_read: 0.1 },
		},
	};
	const est = (max_input_tokens: number, max_output_tokens: number) => ({
		model: "m",
		max_input_tokens,
		max_output_tokens,
	});

	test("refuses, before it is sent, a request whose worst case would exceed the budget, and stays stopped", () => {
		const budget = new Budget(1, table);
		// worst case: 100k x $2 + 50k x $10 = $0.70
		budget.beforeRequest("caller", est(100_000, 50_000));
		budget.afterRequest("caller", {
			kind: "usage",
			usage: usage("m", 100_000, 30_000),
		}); // $0.40; another $0.70 would make $1.10
		expect(budget.totals().total_usd).toBeCloseTo(0.4, 10);
		expect(() => budget.beforeRequest("judge", est(100_000, 50_000))).toThrow(
			SpendRefused,
		);
		expect(budget.stop).toMatchObject({
			role: "judge",
			model: "m",
			max_usd: 1,
		});
		expect(budget.stop?.spent_usd).toBeCloseTo(0.4, 10);
		expect(budget.stop?.next_request_usd).toBeCloseTo(0.7, 10);
		// Nothing was charged for the refused request; a small one is refused too once stopped.
		expect(budget.totals().total_usd).toBeCloseTo(0.4, 10);
		expect(() => budget.beforeRequest("caller", est(1, 1))).toThrow(
			SpendRefused,
		);
	});

	test("an unknown outcome is charged at the estimate; an error status is not charged", () => {
		const budget = new Budget(10, table);
		budget.beforeRequest("judge", est(1000, 1000));
		budget.afterRequest("judge", {
			kind: "unknown",
			estimate: est(1000, 1000),
		});
		budget.beforeRequest("judge", est(1000, 1000));
		budget.afterRequest("judge", { kind: "not_billed" });
		const totals = budget.totals();
		expect(totals.total_usd).toBeCloseTo((1000 * 2 + 1000 * 10) / 1e6, 12);
		expect(totals.by_role.judge).toMatchObject({ requests: 2 });
		expect(totals.by_role.judge.estimated_usd).toBeCloseTo(0.012, 12);
	});

	test("a request in flight counts against the budget until it reports", () => {
		const budget = new Budget(1, table);
		budget.beforeRequest("caller", est(100_000, 50_000)); // $0.70 pending
		expect(() => budget.beforeRequest("judge", est(100_000, 50_000))).toThrow(
			SpendRefused,
		);
	});

	test("an unpriced model is refused, not sent free", () => {
		const budget = new Budget(1, table);
		expect(() =>
			budget.beforeRequest("caller", { ...est(1, 1), model: "other" }),
		).toThrow(/no price/);
	});

	test("totals split by role", () => {
		const budget = new Budget(10, table);
		for (const role of ["caller", "judge", "receptionist"] as const) {
			budget.beforeRequest(role, est(10, 10));
			budget.afterRequest(role, {
				kind: "usage",
				usage: usage("m", 1000, 100),
			});
		}
		const t = budget.totals();
		expect(Object.keys(t.by_role).sort()).toEqual([
			"caller",
			"judge",
			"receptionist",
			"reply_judge",
		]);
		expect(t.by_role.caller.usd).toBeCloseTo(0.002, 12);
		expect(t.by_role.reply_judge.requests).toBe(0);
		expect(t.total_usd).toBeCloseTo(0.006, 12);
	});
});
