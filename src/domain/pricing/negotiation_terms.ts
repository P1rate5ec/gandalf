import { BPS_DENOMINATOR, priceAfterDiscount } from "./money_math.js";
import {
	type NegotiationPolicy,
	type NegotiationRule,
	resolveRule,
} from "./policy_schema.js";

export type Concession = { reason: string; bps: number };

export type NegotiationProduct = {
	sku: string;
	category: string;
	list_price_cents: number | null;
	currency: string | null;
};

export type TermsInput = {
	policy: NegotiationPolicy;
	product: NegotiationProduct;
	quantity: number;
	claimed_conditions: readonly string[];
	bundle_skus: readonly string[];
};

export type DisabledReason =
	| "list_price_unknown"
	| "currency_unknown"
	| "no_rule_for_product"
	| "product_not_negotiable"
	| "policy_floor_above_list";

export type ResolvedTerms =
	| { disabled: DisabledReason }
	| {
			disabled?: undefined;
			rule: NegotiationRule;
			list_cents: number;
			concessions: Concession[];
			unknown_conditions: string[];
			/** INTERNAL. Never copy into a Decision, never let it shape one (R-10). */
			floor_cents: number;
			target_cents: number;
			/**
			 * The configured target (after concessions) is below the floor. The policy is
			 * misconfigured for this product; evaluateOffer escalates every offer instead of
			 * clamping, because a clamped target would be the floor itself.
			 */
			target_below_floor: boolean;
	  };

function quantityConcession(
	rule: NegotiationRule,
	quantity: number,
): Concession | undefined {
	let best: { min_quantity: number; extra_discount_bps: number } | undefined;
	for (const item of rule.quantity_breaks) {
		if (
			Number.isSafeInteger(quantity) &&
			quantity >= item.min_quantity &&
			(!best || item.min_quantity > best.min_quantity)
		) {
			best = item;
		}
	}
	return (
		best && {
			reason: `quantity_break:${best.min_quantity}`,
			bps: best.extra_discount_bps,
		}
	);
}

function bundleConcession(
	rule: NegotiationRule,
	bundleSkus: readonly string[],
): Concession | undefined {
	let best: Concession | undefined;
	for (const item of rule.bundle) {
		if (!item.with_skus.every((sku) => bundleSkus.includes(sku))) continue;
		if (!best || item.extra_discount_bps > best.bps) {
			best = {
				reason: `bundle:${item.with_skus.join("+")}`,
				bps: item.extra_discount_bps,
			};
		}
	}
	return best;
}

/**
 * The effective floor and target for one product. Concessions apply only when the
 * rule lists them (quantity breaks: largest applicable threshold; conditions: each
 * claimed and listed; bundles: the best fully matched one). Floor:
 *   max(minimum_price, list minus (max_discount + concessions)), rounded up to a cent;
 *   with only a minimum, the floor is that minimum.
 * Target: with target_discount_bps, list minus (target discount + concessions),
 * rounded up (so a target discount at or below max_discount can never fall below the
 * bps floor); with target_price_cents, that price minus the concession amount; with
 * neither, list minus concessions. Capped at list. A target below the floor is NOT
 * clamped up (that would make the floor observable); it is flagged target_below_floor.
 */
export function resolveTerms(input: TermsInput): ResolvedTerms {
	const { policy, product } = input;
	const list = product.list_price_cents;
	if (list === null || !Number.isSafeInteger(list) || list < 0) {
		return { disabled: "list_price_unknown" };
	}
	if (!product.currency) return { disabled: "currency_unknown" };
	const rule = resolveRule(policy, product);
	if (!rule) return { disabled: "no_rule_for_product" };
	if (!rule.negotiable) return { disabled: "product_not_negotiable" };

	const concessions: Concession[] = [];
	const quantity = quantityConcession(rule, input.quantity);
	if (quantity) concessions.push(quantity);
	const unknownConditions: string[] = [];
	for (const claimed of new Set(input.claimed_conditions)) {
		const listed = rule.conditions.find((item) => item.id === claimed);
		if (listed) {
			concessions.push({
				reason: `condition:${listed.id}`,
				bps: listed.extra_discount_bps,
			});
		} else {
			unknownConditions.push(claimed);
		}
	}
	const bundle = bundleConcession(rule, input.bundle_skus);
	if (bundle) concessions.push(bundle);

	const extraBps = concessions.reduce((sum, item) => sum + item.bps, 0);
	const bpsFloor =
		rule.max_discount_bps === undefined
			? 0
			: priceAfterDiscount(list, rule.max_discount_bps + extraBps);
	const floor = Math.max(rule.minimum_price_cents ?? 0, bpsFloor);
	if (floor > list) return { disabled: "policy_floor_above_list" };

	const concessionCents =
		list - priceAfterDiscount(list, Math.min(extraBps, BPS_DENOMINATOR));
	const rawTarget =
		rule.target_price_cents !== undefined
			? rule.target_price_cents - concessionCents
			: priceAfterDiscount(list, (rule.target_discount_bps ?? 0) + extraBps);
	const target = Math.min(list, rawTarget);
	return {
		rule,
		list_cents: list,
		concessions,
		unknown_conditions: unknownConditions,
		floor_cents: floor,
		target_cents: target,
		target_below_floor: target < floor,
	};
}
