import { describe, expect, test } from "vitest";
import {
	parseNegotiationPolicy,
	validatePolicyAgainstCatalog,
} from "../../../src/domain/pricing/index.js";

const rule = { max_discount_bps: 1000 };
const base = {
	version: 3,
	currency: "USD",
	default_rule: rule,
	required_terms: { validity_days: 7 },
	approval: "owner_required",
};

function parse(overrides: Record<string, unknown>) {
	return parseNegotiationPolicy({ ...base, ...overrides });
}
function rejected(overrides: Record<string, unknown>): boolean {
	return !parse(overrides).ok;
}

describe("parseNegotiationPolicy", () => {
	test("accepts a minimal policy and applies defaults", () => {
		const r = parse({});
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.value.max_counter_rounds).toBe(2);
			expect(r.value.category_rules).toEqual({});
			expect(r.value.product_rules).toEqual({});
			expect(r.value.escalation).toEqual({});
			expect(r.value.default_rule?.negotiable).toBe(true);
			expect(r.value.default_rule?.quantity_breaks).toEqual([]);
		}
	});
	test("accepts a full policy", () => {
		const r = parse({
			category_rules: {
				lumber: {
					target_discount_bps: 300,
					max_discount_bps: 800,
					minimum_price_cents: 500,
					quantity_breaks: [
						{ min_quantity: 10, extra_discount_bps: 100 },
						{ min_quantity: 50, extra_discount_bps: 200 },
					],
					conditions: [{ id: "pickup", extra_discount_bps: 200 }],
					bundle: [{ with_skus: ["B"], extra_discount_bps: 100 }],
					negotiable: true,
				},
			},
			product_rules: { "CP-1": { minimum_price_cents: 900 } },
			escalation: {
				order_total_cents_above: 500000,
				discount_bps_above: 1500,
				quantity_above: 100,
			},
			required_terms: {
				deposit_bps: 2500,
				tax_note: "plus tax",
				delivery_fee_cents: 4000,
				warranty_text: "1 year",
				validity_days: 14,
			},
			approval: "auto_within_policy",
			max_counter_rounds: 3,
		});
		expect(r.ok).toBe(true);
	});
	test("rejects non-objects and unknown keys", () => {
		expect(parseNegotiationPolicy(null).ok).toBe(false);
		expect(parseNegotiationPolicy("x").ok).toBe(false);
		expect(rejected({ surprise: 1 })).toBe(true);
		expect(rejected({ default_rule: { ...rule, surprise: 1 } })).toBe(true);
	});
	test("rejects bad version, currency, approval, rounds", () => {
		expect(rejected({ version: 0 })).toBe(true);
		expect(rejected({ version: 1.5 })).toBe(true);
		expect(rejected({ currency: "usd" })).toBe(true);
		expect(rejected({ currency: "US" })).toBe(true);
		expect(rejected({ approval: "whenever" })).toBe(true);
		expect(rejected({ max_counter_rounds: -1 })).toBe(true);
		expect(rejected({ max_counter_rounds: 11 })).toBe(true);
		expect(rejected({ required_terms: {} })).toBe(true);
		expect(rejected({ required_terms: { validity_days: 0 } })).toBe(true);
		expect(
			rejected({ required_terms: { validity_days: 7, deposit_bps: 10_001 } }),
		).toBe(true);
	});
	test("a rule needs at least one floor", () => {
		expect(rejected({ default_rule: {} })).toBe(true);
		expect(rejected({ default_rule: { target_discount_bps: 100 } })).toBe(true);
		expect(rejected({ default_rule: { minimum_price_cents: 100 } })).toBe(
			false,
		);
		expect(rejected({ default_rule: { max_discount_bps: 0 } })).toBe(false);
	});
	test("rejects negative, fractional and over-100% values", () => {
		expect(rejected({ default_rule: { max_discount_bps: -1 } })).toBe(true);
		expect(rejected({ default_rule: { max_discount_bps: 10_001 } })).toBe(true);
		expect(rejected({ default_rule: { max_discount_bps: 10.5 } })).toBe(true);
		expect(rejected({ default_rule: { max_discount_bps: 10_000 } })).toBe(
			false,
		);
		expect(rejected({ default_rule: { minimum_price_cents: -1 } })).toBe(true);
		expect(rejected({ default_rule: { minimum_price_cents: 1.5 } })).toBe(true);
		expect(
			rejected({ default_rule: { ...rule, target_discount_bps: -1 } }),
		).toBe(true);
		expect(
			rejected({ default_rule: { ...rule, target_price_cents: -1 } }),
		).toBe(true);
		expect(rejected({ escalation: { order_total_cents_above: -1 } })).toBe(
			true,
		);
		expect(rejected({ escalation: { discount_bps_above: 10_001 } })).toBe(true);
		expect(rejected({ escalation: { quantity_above: -1 } })).toBe(true);
	});
	test("target must be consistent with the floor and single-form", () => {
		expect(
			rejected({ default_rule: { ...rule, target_discount_bps: 1001 } }),
		).toBe(true);
		expect(
			rejected({ default_rule: { ...rule, target_discount_bps: 1000 } }),
		).toBe(false);
		expect(
			rejected({
				default_rule: { minimum_price_cents: 900, target_price_cents: 899 },
			}),
		).toBe(true);
		expect(
			rejected({
				default_rule: {
					...rule,
					target_discount_bps: 100,
					target_price_cents: 9000,
				},
			}),
		).toBe(true);
	});
	test("rejects duplicate or invalid quantity breaks and conditions", () => {
		const dup = [
			{ min_quantity: 10, extra_discount_bps: 100 },
			{ min_quantity: 10, extra_discount_bps: 200 },
		];
		expect(rejected({ default_rule: { ...rule, quantity_breaks: dup } })).toBe(
			true,
		);
		expect(
			rejected({
				default_rule: {
					...rule,
					quantity_breaks: [{ min_quantity: 0, extra_discount_bps: 1 }],
				},
			}),
		).toBe(true);
		expect(
			rejected({
				default_rule: {
					...rule,
					quantity_breaks: [{ min_quantity: 5, extra_discount_bps: 10_001 }],
				},
			}),
		).toBe(true);
		const dupCond = [
			{ id: "pickup", extra_discount_bps: 100 },
			{ id: "pickup", extra_discount_bps: 100 },
		];
		expect(rejected({ default_rule: { ...rule, conditions: dupCond } })).toBe(
			true,
		);
		expect(
			rejected({
				default_rule: {
					...rule,
					conditions: [{ id: "", extra_discount_bps: 1 }],
				},
			}),
		).toBe(true);
		expect(
			rejected({
				default_rule: {
					...rule,
					bundle: [{ with_skus: [], extra_discount_bps: 1 }],
				},
			}),
		).toBe(true);
	});
	test("issues are reported with paths", () => {
		const r = parse({ default_rule: { max_discount_bps: -1 } });
		expect(!r.ok && r.error.code).toBe("invalid_policy");
		expect(!r.ok && r.error.issues.join(" ")).toContain("default_rule");
	});
});

describe("validatePolicyAgainstCatalog", () => {
	const policyResult = parse({
		default_rule: { minimum_price_cents: 5000 },
		product_rules: { B: { minimum_price_cents: 20_000 } },
	});
	if (!policyResult.ok) throw new Error("fixture invalid");
	const policy = policyResult.value;
	test("flags floors above list price", () => {
		const issues = validatePolicyAgainstCatalog(policy, [
			{ sku: "A", category: "x", list_price_cents: 4999 },
			{ sku: "B", category: "x", list_price_cents: 10_000 },
			{ sku: "C", category: "x", list_price_cents: 5000 },
			{ sku: "D", category: "x", list_price_cents: null },
		]);
		expect(issues.map((i) => i.sku)).toEqual(["A", "B"]);
		expect(issues[0]?.code).toBe("floor_above_list_price");
	});
});
