import { expect, test } from "vitest";
import {
	type NegotiationPolicy,
	parseNegotiationPolicy,
	validatePolicyAgainstCatalog,
} from "../../../src/domain/pricing/index.js";

function policyOf(rule: Record<string, unknown>): NegotiationPolicy {
	const parsed = parseNegotiationPolicy({
		version: 1,
		currency: "CAD",
		default_rule: rule,
		required_terms: { validity_days: 7 },
		approval: "owner_required",
	});
	if (!parsed.ok) throw new Error(parsed.error.issues.join("; "));
	return parsed.value;
}

const DOOR = { sku: "DOOR-1", category: "doors", list_price_cents: 10_000 };

const BOTH = {
	conditions: [
		{ id: "pickup", extra_discount_bps: 200 },
		{ id: "pay_in_full", extra_discount_bps: 200 },
	],
	quantity_breaks: [
		{ min_quantity: 2, extra_discount_bps: 100 },
		{ min_quantity: 10, extra_discount_bps: 300 },
	],
	bundle: [{ with_skus: ["TRIM-1"], extra_discount_bps: 200 }],
};

test("a smaller quantity break with a larger discount is checked", () => {
	// q>=2: 9000-500 = 8500 < 8600. q>=10: 8900. The old check saw only q=1 and q=10.
	const policy = policyOf({
		target_price_cents: 9_000,
		minimum_price_cents: 8_600,
		quantity_breaks: [
			{ min_quantity: 2, extra_discount_bps: 500 },
			{ min_quantity: 10, extra_discount_bps: 100 },
		],
	});
	expect(validatePolicyAgainstCatalog(policy, [DOOR])).toEqual([
		expect.objectContaining({ code: "target_below_floor", sku: "DOOR-1" }),
	]);
});

test("every combination at or above the floor gives no issue", () => {
	// worst case 200+200+300+200 = 900 bps: 9500-900 = 8600 = floor.
	expect(
		validatePolicyAgainstCatalog(
			policyOf({
				target_price_cents: 9_500,
				minimum_price_cents: 8_600,
				...BOTH,
			}),
			[DOOR],
		),
	).toEqual([]);
});

test("one cent below the floor in the worst combination is reported", () => {
	expect(
		validatePolicyAgainstCatalog(
			policyOf({
				target_price_cents: 9_500,
				minimum_price_cents: 8_601,
				...BOTH,
			}),
			[DOOR],
		).map((i) => i.code),
	).toEqual(["target_below_floor"]);
});
