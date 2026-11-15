// r2-money-leads ruling 1 (D-026) applied to the negotiation policy: one money limit and one
// quantity limit for every amount and quantity a policy can carry. Above the limit the policy
// is refused with an issue naming the field's path; exactly at the limit it is accepted.
import { describe, expect, test } from "vitest";
import {
	MAX_AMOUNT_MINOR_UNITS,
	MAX_QUANTITY,
	parseNegotiationPolicy,
} from "../../../src/domain/pricing/index.js";

const BASE = {
	version: 1,
	currency: "CAD",
	default_rule: { max_discount_bps: 1000 },
	required_terms: { validity_days: 7 },
	approval: "owner_required",
};

type Case = [path: string, build: (n: number) => Record<string, unknown>];

/** Minor-unit fields, by the path parseNegotiationPolicy reports. */
const AMOUNTS: Case[] = [
	[
		"default_rule.minimum_price_cents",
		(n) => ({ default_rule: { minimum_price_cents: n } }),
	],
	[
		"default_rule.target_price_cents",
		(n) => ({
			default_rule: { max_discount_bps: 1000, target_price_cents: n },
		}),
	],
	[
		"category_rules.tile.minimum_price_cents",
		(n) => ({ category_rules: { tile: { minimum_price_cents: n } } }),
	],
	[
		"product_rules.CP-1.target_price_cents",
		(n) => ({
			product_rules: {
				"CP-1": { max_discount_bps: 1000, target_price_cents: n },
			},
		}),
	],
	[
		"escalation.order_total_cents_above",
		(n) => ({ escalation: { order_total_cents_above: n } }),
	],
	[
		"required_terms.delivery_fee_cents",
		(n) => ({ required_terms: { validity_days: 7, delivery_fee_cents: n } }),
	],
];

/** Quantity fields. */
const QUANTITIES: Case[] = [
	["escalation.quantity_above", (n) => ({ escalation: { quantity_above: n } })],
	[
		"default_rule.quantity_breaks.0.min_quantity",
		(n) => ({
			default_rule: {
				max_discount_bps: 1000,
				quantity_breaks: [{ min_quantity: n, extra_discount_bps: 100 }],
			},
		}),
	],
];

function issues(overrides: Record<string, unknown>): string[] {
	const r = parseNegotiationPolicy({ ...BASE, ...overrides });
	return r.ok ? [] : r.error.issues;
}

const startsWithPath = (path: string) =>
	expect.stringMatching(
		new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: `),
	);

describe("a policy amount above the money limit is refused at its path", () => {
	test.each(AMOUNTS)("%s: limit + 1 is refused", (path, build) => {
		expect(issues(build(MAX_AMOUNT_MINOR_UNITS + 1))).toEqual(
			expect.arrayContaining([startsWithPath(path)]),
		);
	});

	test.each(AMOUNTS)("guard: %s at the limit is accepted", (_path, build) => {
		expect(issues(build(MAX_AMOUNT_MINOR_UNITS))).toEqual([]);
	});
});

describe("a policy quantity above the quantity limit is refused at its path", () => {
	test.each(QUANTITIES)("%s: limit + 1 is refused", (path, build) => {
		expect(issues(build(MAX_QUANTITY + 1))).toEqual(
			expect.arrayContaining([startsWithPath(path)]),
		);
	});

	test.each(QUANTITIES)(
		"guard: %s at the limit is accepted",
		(_path, build) => {
			expect(issues(build(MAX_QUANTITY))).toEqual([]);
		},
	);
});
