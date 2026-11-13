import { resolveTerms } from "./negotiation_terms.js";
import {
	type NegotiationPolicy,
	type NegotiationRule,
	resolveRule,
} from "./policy_schema.js";

export type CatalogIssue = {
	code: "floor_above_list_price" | "target_below_floor";
	sku: string;
	message: string;
};

export type CatalogProduct = {
	sku: string;
	category: string;
	list_price_cents: number | null;
};

/**
 * Whether any concession combination the rule allows puts the target below the floor.
 * Every combination is tried: quantities 1 and each break's own threshold (thresholds are
 * unique, so each break is the one applied there), every subset of the condition ids,
 * and no bundle or each bundle's own skus (the runtime applies the best fully matched
 * bundle, so these sets reach every bundle that can ever apply). The schema's list
 * limits bound this at 5 x 64 x 5 resolveTerms calls per product.
 */
function reachesBelowFloor(
	policy: NegotiationPolicy,
	product: CatalogProduct,
	rule: NegotiationRule,
): boolean {
	const quantities = [1, ...rule.quantity_breaks.map((b) => b.min_quantity)];
	const ids = rule.conditions.map((item) => item.id);
	const bundles = [[], ...rule.bundle.map((item) => item.with_skus)];
	for (const quantity of quantities) {
		for (let mask = 0; mask < 2 ** ids.length; mask++) {
			const claimed = ids.filter((_, bit) => (mask >> bit) & 1);
			for (const bundle_skus of bundles) {
				const terms = resolveTerms({
					policy,
					product: { ...product, currency: policy.currency },
					quantity,
					claimed_conditions: claimed,
					bundle_skus,
				});
				if (terms.disabled === undefined && terms.target_below_floor) {
					return true;
				}
			}
		}
	}
	return false;
}

/**
 * Policy validation that needs the catalog, run by the owner's activation and on every
 * offer evaluation against the active catalog:
 *  - a minimum price above a list price;
 *  - a target that falls below the floor under any combination of concessions the rule
 *    allows (quantity breaks, conditions, bundles; see reachesBelowFloor). At run time
 *    such a combination would escalate every offer (R-10: the target is never clamped
 *    to the floor, because a clamped ask would reveal the floor), so the response would
 *    depend on the floor. One issue per product, at the first combination found.
 */
export function validatePolicyAgainstCatalog(
	policy: NegotiationPolicy,
	products: readonly CatalogProduct[],
): CatalogIssue[] {
	const issues: CatalogIssue[] = [];
	for (const product of products) {
		const rule = resolveRule(policy, product);
		if (
			rule?.minimum_price_cents !== undefined &&
			product.list_price_cents !== null &&
			rule.minimum_price_cents > product.list_price_cents
		) {
			issues.push({
				code: "floor_above_list_price",
				sku: product.sku,
				message: `Minimum price exceeds the list price of ${product.sku}.`,
			});
			continue;
		}
		if (!rule) continue;
		if (reachesBelowFloor(policy, product, rule)) {
			issues.push({
				code: "target_below_floor",
				sku: product.sku,
				message: `The target price of ${product.sku}, after concessions, is below its minimum; every offer for it would go to the owner.`,
			});
		}
	}
	return issues;
}
