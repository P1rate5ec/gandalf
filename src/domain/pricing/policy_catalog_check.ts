import { resolveTerms } from "./negotiation_terms.js";
import { type NegotiationPolicy, resolveRule } from "./policy_schema.js";

export type CatalogIssue = {
	code: "floor_above_list_price" | "target_below_floor";
	sku: string;
	message: string;
};

type CatalogProduct = {
	sku: string;
	category: string;
	list_price_cents: number | null;
};

/**
 * Policy validation that needs the catalog, for the owner before activation:
 *  - a minimum price above a list price;
 *  - a target that falls below the floor, with no concessions or with every concession
 *    the rule allows (all conditions, the largest quantity break, every bundle). At run
 *    time such a product escalates every offer (R-10: the target is never clamped to the
 *    floor, because a clamped ask would reveal the floor).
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
		const base = {
			policy,
			product: { ...product, currency: policy.currency },
			quantity: 1,
			claimed_conditions: [] as string[],
			bundle_skus: [] as string[],
		};
		const largestBreak = Math.max(
			1,
			...rule.quantity_breaks.map((item) => item.min_quantity),
		);
		const allConcessions = {
			...base,
			quantity: largestBreak,
			claimed_conditions: rule.conditions.map((item) => item.id),
			bundle_skus: rule.bundle.flatMap((item) => item.with_skus),
		};
		const reaches = [base, allConcessions].some((input) => {
			const terms = resolveTerms(input);
			return terms.disabled === undefined && terms.target_below_floor;
		});
		if (reaches) {
			issues.push({
				code: "target_below_floor",
				sku: product.sku,
				message: `The target price of ${product.sku}, after concessions, is below its minimum; every offer for it would go to the owner.`,
			});
		}
	}
	return issues;
}
