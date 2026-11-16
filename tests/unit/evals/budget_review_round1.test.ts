/**
 * Review fix F2: a token count that is not a finite, non-negative integer is charged at the
 * request's worst case, and the committed total can never become non-finite or decrease, so the
 * budget can never fail open.
 */
import { describe, expect, test } from "vitest";
import type { LlmClient, LlmEvent } from "../../../src/adapters/llm/port.js";
import { Budget } from "../../../src/evals/budget.js";
import { MeteredLlmClient } from "../../../src/evals/metered.js";
import {
	type ModelUsage,
	type RequestEstimate,
	type SpendOutcome,
	SpendRefused,
	type SpendRole,
} from "../../../src/evals/ports.js";
import { loadPrices, worstCaseUsd } from "../../../src/evals/pricing.js";

const prices = loadPrices();
const MODEL = "claude-haiku-5-5";
const estimate: RequestEstimate = {
	model: MODEL,
	max_input_tokens: 10_000,
	max_output_tokens: 8192,
};
const WORST = worstCaseUsd(prices, estimate);

const usage = (
	fields: Partial<Record<keyof ModelUsage, unknown>>,
): ModelUsage =>
	({
		model: MODEL,
		input_tokens: 100,
		output_tokens: 100,
		cache_creation_input_tokens: 0,
		cache_read_input_tokens: 0,
		...fields,
	}) as ModelUsage;

const BAD_COUNTS: unknown[] = [
	undefined,
	null,
	Number.NaN,
	-1,
	1.5,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	"100",
	2 ** 60,
	{},
];
const FIELDS: Exclude<keyof ModelUsage, "model">[] = [
	"input_tokens",
	"output_tokens",
	"cache_creation_input_tokens",
	"cache_read_input_tokens",
];

describe("the budget never fails open on unreadable usage (F2)", () => {
	test.each(
		FIELDS.flatMap((field) =>
			BAD_COUNTS.map((bad) => [field, String(bad)] as const),
		),
	)(
		"usage with %s = %s is charged at the request's worst case",
		(field, label) => {
			const bad = BAD_COUNTS.find((b) => String(b) === label);
			const budget = new Budget(100, prices);
			budget.beforeRequest("caller", estimate);
			budget.afterRequest("caller", {
				kind: "usage",
				usage: usage({ [field]: bad }),
			});
			const t = budget.totals();
			expect(Number.isFinite(t.total_usd)).toBe(true);
			expect(t.total_usd).toBeCloseTo(WORST, 12);
			expect(t.by_role.caller.estimated_usd).toBeCloseTo(WORST, 12);
			for (const f of FIELDS)
				expect(Number.isFinite(t.by_role.caller[f])).toBe(true);
		},
	);

	test("the reviewer's reproduction: a response missing input_tokens, then real ones, is refused once the limit is near", () => {
		const budget = new Budget(0.01, prices);
		const small: RequestEstimate = {
			model: MODEL,
			max_input_tokens: 2000,
			max_output_tokens: 8192,
		};
		let refusedAt = -1;
		for (let i = 0; i < 20; i++) {
			try {
				budget.beforeRequest("caller", small);
			} catch (error) {
				expect(error).toBeInstanceOf(SpendRefused);
				refusedAt = i;
				break;
			}
			budget.afterRequest("caller", {
				kind: "usage",
				usage:
					i === 0
						? usage({ input_tokens: undefined, output_tokens: 8000 })
						: usage({ input_tokens: 1500, output_tokens: 8000 }),
			});
		}
		expect(refusedAt).toBeGreaterThan(0);
		expect(refusedAt).toBeLessThan(20);
		expect(Number.isFinite(budget.totals().total_usd)).toBe(true);
		// Usage within each request's estimate keeps the total within the limit.
		expect(budget.totals().total_usd).toBeLessThanOrEqual(0.01);
	});

	test("an estimate whose worst case is not finite is refused before it is sent", () => {
		const budget = new Budget(100, prices);
		for (const bad of [Number.NaN, -5, Number.POSITIVE_INFINITY, 1.5])
			expect(() =>
				budget.beforeRequest("caller", { ...estimate, max_input_tokens: bad }),
			).toThrow(SpendRefused);
	});

	test("an enormous but well-formed count is charged as reported, stays finite, and stops further requests", () => {
		const budget = new Budget(100, prices);
		budget.beforeRequest("judge", estimate);
		budget.afterRequest("judge", {
			kind: "usage",
			usage: usage({ output_tokens: Number.MAX_SAFE_INTEGER }),
		});
		// MAX_SAFE_INTEGER tokens is finite in dollars; a further enormous count would not be.
		const t = budget.totals();
		expect(Number.isFinite(t.total_usd)).toBe(true);
		expect(() => budget.beforeRequest("judge", estimate)).toThrow(SpendRefused);
	});

	test("property: over random sequences with garbage outcomes, the committed total never decreases and never becomes non-finite", () => {
		// A small seeded generator: deterministic, no dependency.
		let seed = 0x5eed;
		const rand = (): number => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed / 0x7fffffff;
		};
		const pick = <T>(xs: readonly T[]): T =>
			xs[Math.floor(rand() * xs.length)] as T;
		const counts: unknown[] = [
			...BAD_COUNTS,
			0,
			1,
			50,
			1000,
			40_000,
			2_000_000,
		];
		const roles: SpendRole[] = [
			"caller",
			"judge",
			"receptionist",
			"reply_judge",
		];
		const models = ["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"];
		for (let round = 0; round < 200; round++) {
			const budget = new Budget(1 + rand() * 50, prices);
			let last = 0;
			for (let step = 0; step < 60; step++) {
				const role = pick(roles);
				const est: RequestEstimate = {
					model: pick(models),
					max_input_tokens: pick([
						0,
						100,
						50_000,
						150_000,
						...(rand() < 0.1 ? [Number.NaN, -1] : []),
					]),
					max_output_tokens: pick([16, 400, 8192, 16_000]),
				};
				try {
					budget.beforeRequest(role, est);
				} catch (error) {
					expect(error).toBeInstanceOf(SpendRefused);
				}
				const outcome: SpendOutcome = pick<SpendOutcome>([
					{ kind: "not_billed" },
					{ kind: "unknown", estimate: est },
					{
						kind: "usage",
						usage: usage({
							model: est.model,
							input_tokens: pick(counts),
							output_tokens: pick(counts),
							cache_creation_input_tokens: pick(counts),
							cache_read_input_tokens: pick(counts),
						}),
					},
				]);
				budget.afterRequest(role, outcome);
				const total = budget.totals().total_usd;
				expect(Number.isFinite(total)).toBe(true);
				expect(total).toBeGreaterThanOrEqual(last);
				last = total;
				for (const r of roles) {
					const c = budget.totals().by_role[r];
					for (const v of Object.values(c))
						expect(Number.isFinite(v)).toBe(true);
				}
			}
		}
	});
});

describe("the receptionist's metered client checks usage too (F2)", () => {
	const inner = (done: unknown): LlmClient => ({
		stream: () =>
			(async function* (): AsyncGenerator<LlmEvent> {
				yield { type: "text_delta", text: "Hello." };
				yield { type: "done", usage: done } as LlmEvent;
			})(),
	});
	const request = {
		system: "s",
		messages: [{ role: "user", content: "hi" }],
		tools: [],
		max_output_tokens: 400,
	} as unknown as Parameters<LlmClient["stream"]>[0];

	test.each([
		["missing input", { output_tokens: 20 }],
		["NaN output", { input_tokens: 10, output_tokens: Number.NaN }],
		["negative input", { input_tokens: -10, output_tokens: 20 }],
		["fractional output", { input_tokens: 10, output_tokens: 2.5 }],
	])(
		"a done event with %s is reported as unknown, charged at the worst case",
		async (_label, done) => {
			const seen: { role: SpendRole; outcome: SpendOutcome }[] = [];
			const client = new MeteredLlmClient(inner(done), MODEL, {
				beforeRequest() {},
				afterRequest(role, outcome) {
					seen.push({ role, outcome });
				},
			});
			for await (const _ of client.stream(
				request,
				new AbortController().signal,
			)) {
				// drain
			}
			expect(seen).toHaveLength(1);
			expect(seen[0]?.outcome.kind).toBe("unknown");
		},
	);
});
