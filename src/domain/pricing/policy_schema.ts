import { z } from "zod";
import { err, ok, type Result } from "../shared/result.js";
import { MAX_AMOUNT_MINOR_UNITS, MAX_QUANTITY } from "./money_math.js";

/**
 * Upper bounds on a rule's lists. They bound the catalog check, which enumerates
 * (quantity_breaks + 1) x 2^conditions x (bundle + 1) combinations per product.
 */
export const POLICY_LIST_LIMITS = {
	conditions: 6,
	quantity_breaks: 4,
	bundle: 4,
	bundle_skus: 4,
} as const;

const bps = z.int().min(0).max(10_000);
/** D-026: one money limit and one quantity limit for every policy field, as everywhere. */
const cents = z
	.int()
	.min(0)
	.max(
		MAX_AMOUNT_MINOR_UNITS,
		`must be at most ${MAX_AMOUNT_MINOR_UNITS} (the money limit)`,
	);
const quantityFrom = (min: number) =>
	z
		.int()
		.min(min)
		.max(MAX_QUANTITY, `must be at most ${MAX_QUANTITY} (the quantity limit)`);

const quantityBreakSchema = z.strictObject({
	min_quantity: quantityFrom(1),
	extra_discount_bps: bps,
});
const conditionSchema = z.strictObject({
	/** "pickup" | "pay_in_full" | "flexible_timeline" | "as_is_condition" | any owner-defined id */
	id: z.string().min(1),
	extra_discount_bps: bps,
});
const bundleSchema = z.strictObject({
	with_skus: z
		.array(z.string().min(1))
		.min(1)
		.max(POLICY_LIST_LIMITS.bundle_skus),
	extra_discount_bps: bps,
});

export const ruleSchema = z
	.strictObject({
		target_price_cents: cents.optional(),
		target_discount_bps: bps.optional(),
		minimum_price_cents: cents.optional(),
		max_discount_bps: bps.optional(),
		quantity_breaks: z
			.array(quantityBreakSchema)
			.max(POLICY_LIST_LIMITS.quantity_breaks)
			.default([]),
		conditions: z
			.array(conditionSchema)
			.max(POLICY_LIST_LIMITS.conditions)
			.default([]),
		bundle: z.array(bundleSchema).max(POLICY_LIST_LIMITS.bundle).default([]),
		negotiable: z.boolean().default(true),
	})
	.superRefine((rule, ctx) => {
		const add = (message: string) => ctx.addIssue({ code: "custom", message });
		if (
			rule.minimum_price_cents === undefined &&
			rule.max_discount_bps === undefined
		) {
			add("a rule needs minimum_price_cents or max_discount_bps");
		}
		if (
			rule.target_price_cents !== undefined &&
			rule.target_discount_bps !== undefined
		) {
			add("give target_price_cents or target_discount_bps, not both");
		}
		if (
			rule.target_discount_bps !== undefined &&
			rule.max_discount_bps !== undefined &&
			rule.target_discount_bps > rule.max_discount_bps
		) {
			add("target_discount_bps exceeds max_discount_bps");
		}
		if (
			rule.target_price_cents !== undefined &&
			rule.minimum_price_cents !== undefined &&
			rule.target_price_cents < rule.minimum_price_cents
		) {
			add("target_price_cents is below minimum_price_cents");
		}
		const quantities = rule.quantity_breaks.map((item) => item.min_quantity);
		if (new Set(quantities).size !== quantities.length) {
			add("duplicate quantity break");
		}
		const ids = rule.conditions.map((item) => item.id);
		if (new Set(ids).size !== ids.length) add("duplicate condition id");
	});

export type NegotiationRule = z.output<typeof ruleSchema>;

export const negotiationPolicySchema = z.strictObject({
	version: z.int().min(1),
	currency: z.string().regex(/^[A-Z]{3}$/),
	default_rule: ruleSchema.optional(),
	category_rules: z.record(z.string(), ruleSchema).default({}),
	product_rules: z.record(z.string(), ruleSchema).default({}),
	escalation: z
		.strictObject({
			order_total_cents_above: cents.optional(),
			discount_bps_above: bps.optional(),
			quantity_above: quantityFrom(0).optional(),
		})
		.default({}),
	required_terms: z.strictObject({
		deposit_bps: bps.optional(),
		tax_note: z.string().min(1).optional(),
		delivery_fee_cents: cents.optional(),
		warranty_text: z.string().min(1).optional(),
		validity_days: z.int().min(1),
	}),
	approval: z.enum(["owner_required", "auto_within_policy"]),
	max_counter_rounds: z.int().min(0).max(10).default(2),
});

export type NegotiationPolicy = z.output<typeof negotiationPolicySchema>;
export type PolicyError = { code: "invalid_policy"; issues: string[] };

export function parseNegotiationPolicy(
	input: unknown,
): Result<NegotiationPolicy, PolicyError> {
	const parsed = negotiationPolicySchema.safeParse(input);
	if (parsed.success) return ok(parsed.data);
	return err({
		code: "invalid_policy",
		issues: parsed.error.issues.map(
			(issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
		),
	});
}

/** product rule, then category rule, then default; own properties only. */
export function resolveRule(
	policy: NegotiationPolicy,
	product: { sku: string; category: string },
): NegotiationRule | undefined {
	if (Object.hasOwn(policy.product_rules, product.sku)) {
		return policy.product_rules[product.sku];
	}
	if (Object.hasOwn(policy.category_rules, product.category)) {
		return policy.category_rules[product.category];
	}
	return policy.default_rule;
}
