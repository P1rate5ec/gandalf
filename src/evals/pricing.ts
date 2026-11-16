import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { ModelUsage, RequestEstimate } from "./ports.js";

/**
 * The model price table (evals/model_prices.yaml, the one place prices live) and the cost of a
 * request. Rates are US dollars per million tokens. A model the table does not list has no
 * price: every function here throws for it, and the CLI reports it as BLOCKED before a live run.
 */

export const PRICES_PATH = fileURLToPath(
	new URL("../../evals/model_prices.yaml", import.meta.url),
);

const rate = z.number().nonnegative();
const card = z.strictObject({
	input: rate,
	output: rate,
	cache_write_5m: rate,
	cache_read: rate,
});
const modelPrice = card.extend({
	/** A second rate card for prompts longer than `above_input_tokens` (Claude Haiku 5.5). */
	long_prompt: card
		.extend({ above_input_tokens: z.int().positive() })
		.optional(),
});
const tableSchema = z.strictObject({
	taken: z.iso.date(),
	source: z.string().trim().min(1),
	currency: z.literal("USD"),
	unit: z.literal("per_million_tokens"),
	models: z.record(z.string().min(1), modelPrice),
});

export type ModelPrice = z.output<typeof modelPrice>;
export interface PriceTable {
	taken: string;
	source: string;
	models: Readonly<Record<string, ModelPrice>>;
}

export function loadPrices(path: string = PRICES_PATH): PriceTable {
	const raw: unknown = parseYaml(readFileSync(path, "utf8"));
	// YAML reads an unquoted date as a string here (the yaml package's core schema).
	const parsed = tableSchema.safeParse(raw);
	if (!parsed.success)
		throw new Error(
			`${path} is not a valid price table: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
		);
	return parsed.data;
}

/** The models in `models` that the table does not price (deduplicated, in order). */
export function missingPrices(
	table: PriceTable,
	models: readonly string[],
): string[] {
	return [...new Set(models)].filter((m) => !Object.hasOwn(table.models, m));
}

function priceOf(table: PriceTable, model: string): ModelPrice {
	if (!Object.hasOwn(table.models, model))
		throw new Error(
			`no price for model ${model} in the price table (taken ${table.taken}); a live run needs one`,
		);
	return table.models[model] as ModelPrice;
}

function cardFor(
	price: ModelPrice,
	promptTokens: number,
): z.output<typeof card> {
	const long = price.long_prompt;
	return long !== undefined && promptTokens > long.above_input_tokens
		? long
		: price;
}

const PER = 1_000_000;

/** The dollar cost of one response's usage. */
export function costOfUsage(table: PriceTable, usage: ModelUsage): number {
	const price = priceOf(table, usage.model);
	const prompt =
		usage.input_tokens +
		usage.cache_creation_input_tokens +
		usage.cache_read_input_tokens;
	const c = cardFor(price, prompt);
	return (
		(usage.input_tokens * c.input +
			usage.cache_creation_input_tokens * c.cache_write_5m +
			usage.cache_read_input_tokens * c.cache_read +
			usage.output_tokens * c.output) /
		PER
	);
}

/**
 * The most a request can cost: every prompt token at the dearer of the input and cache-write
 * rates, and all of `max_tokens` (thinking and text) as output.
 */
export function worstCaseUsd(
	table: PriceTable,
	estimate: RequestEstimate,
): number {
	const c = cardFor(priceOf(table, estimate.model), estimate.max_input_tokens);
	return (
		(estimate.max_input_tokens * Math.max(c.input, c.cache_write_5m) +
			estimate.max_output_tokens * c.output) /
		PER
	);
}
