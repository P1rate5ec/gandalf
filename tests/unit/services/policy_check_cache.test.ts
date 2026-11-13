import { expect, test } from "vitest";
import {
	type NegotiationPolicy,
	parseNegotiationPolicy,
	validatePolicyAgainstCatalog,
} from "../../../src/domain/pricing/index.js";
import { PolicyCheckCache } from "../../../src/services/policy_check_cache.js";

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
const TRIM = { sku: "TRIM-1", category: "trim", list_price_cents: 2_000 };
const rule = { target_discount_bps: 1_000, minimum_price_cents: 8_600 };

/** A `check` that counts its calls and delegates to the real one. */
function counting() {
	let calls = 0;
	const check: typeof validatePolicyAgainstCatalog = (policy, products) => {
		calls += 1;
		return validatePolicyAgainstCatalog(policy, products);
	};
	return { check, calls: () => calls };
}

test("the same policy and catalog run the check once", () => {
	const cache = new PolicyCheckCache(2);
	const counter = counting();
	const p = policyOf(rule);
	cache.issues(p, [DOOR], counter.check);
	cache.issues(p, [DOOR], counter.check);
	expect(counter.calls()).toBe(1);
	expect(cache.stats).toEqual({ hits: 1, misses: 1, size: 1 });
});

test("an equal policy object built separately is a hit", () => {
	const cache = new PolicyCheckCache(2);
	const counter = counting();
	cache.issues(policyOf(rule), [DOOR], counter.check);
	cache.issues(policyOf(rule), [DOOR], counter.check);
	expect(counter.calls()).toBe(1);
});

test("a list price change is a miss", () => {
	const cache = new PolicyCheckCache(2);
	const counter = counting();
	const p = policyOf(rule);
	cache.issues(p, [DOOR], counter.check);
	cache.issues(p, [{ ...DOOR, list_price_cents: 9_500 }], counter.check);
	expect(counter.calls()).toBe(2);
});

test("catalog order does not matter", () => {
	const cache = new PolicyCheckCache(2);
	const counter = counting();
	const p = policyOf(rule);
	cache.issues(p, [DOOR, TRIM], counter.check);
	cache.issues(p, [TRIM, DOOR], counter.check);
	expect(counter.calls()).toBe(1);
});

test("the oldest entry goes when full", () => {
	const cache = new PolicyCheckCache(2);
	const counter = counting();
	const p = policyOf(rule);
	cache.issues(p, [DOOR], counter.check);
	cache.issues(p, [TRIM], counter.check);
	cache.issues(p, [DOOR, TRIM], counter.check);
	expect(cache.stats.size).toBe(2);
	cache.issues(p, [DOOR], counter.check);
	expect(counter.calls()).toBe(4);
});
