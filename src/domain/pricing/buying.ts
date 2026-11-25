import { z } from "zod";
import { err, ok, type Result } from "../shared/result.js";
import {
	BPS_DENOMINATOR,
	isCents,
	MAX_AMOUNT_MINOR_UNITS,
} from "./money_math.js";

/**
 * What the owner is ready to pay for goods, per category, and the judgement of one asking
 * price. Like negotiation: without an active version nothing is judged. The maximum is the
 * owner's; the counter is the opening share of it, so no drafted text can hold the maximum.
 */

const ruleSchema = z.strictObject({
	maximum_unit_minor: z.number().int().min(1).max(MAX_AMOUNT_MINOR_UNITS),
	/** The share of the maximum a counter opens at. */
	opening_bps: z
		.number()
		.int()
		.min(1)
		.max(BPS_DENOMINATOR - 1),
	maximum_quantity: z.number().int().min(1).max(10_000),
});

export const buyingRulesSchema = z.strictObject({
	currency: z.string().regex(/^[A-Z]{3}$/),
	categories: z
		.record(z.string().trim().min(1).max(60), ruleSchema)
		.refine((c) => Object.keys(c).length >= 1 && Object.keys(c).length <= 50),
});
export type BuyingRules = z.infer<typeof buyingRulesSchema>;

export function parseBuyingLimits(
	raw: unknown,
): Result<BuyingRules, { code: "invalid_limits" }> {
	const parsed = buyingRulesSchema.safeParse(raw);
	if (!parsed.success) return err({ code: "invalid_limits" });
	const names = Object.keys(parsed.data.categories).map(nameOf);
	return new Set(names).size === names.length
		? ok(parsed.data)
		: err({ code: "invalid_limits" });
}

export interface PurchaseJudgement {
	readonly decision: "within_limit" | "counter" | "over_limit" | "not_judged";
	readonly reason: string;
	readonly version: number | null;
	readonly counter_unit_minor: number | null;
}

const nameOf = (category: string): string => category.trim().toLowerCase();

export function evaluatePurchase(input: {
	readonly limits: {
		readonly version: number;
		readonly rules: BuyingRules;
	} | null;
	readonly category: string | null;
	readonly quantity: number | null;
	readonly asking_unit_minor: number | null;
	readonly currency: string | null;
}): PurchaseJudgement {
	const { limits } = input;
	const say = (
		decision: PurchaseJudgement["decision"],
		reason: string,
		counter_unit_minor: number | null = null,
	): PurchaseJudgement => ({
		decision,
		reason,
		version: limits?.version ?? null,
		counter_unit_minor,
	});
	if (limits === null) return say("not_judged", "no_active_limits");
	if (input.category === null) return say("not_judged", "category_unknown");
	const wanted = nameOf(input.category);
	const rule = Object.entries(limits.rules.categories).find(
		([name]) => nameOf(name) === wanted,
	)?.[1];
	if (rule === undefined) return say("not_judged", "category_without_limit");
	if (input.asking_unit_minor === null || !isCents(input.asking_unit_minor))
		return say("not_judged", "no_asking_price");
	if (input.currency !== limits.rules.currency)
		return say("not_judged", "other_currency");
	if (input.quantity === null) return say("not_judged", "quantity_unknown");
	if (input.quantity > rule.maximum_quantity)
		return say("over_limit", "too_many");
	const opening = Math.floor(
		(rule.maximum_unit_minor * rule.opening_bps) / BPS_DENOMINATOR,
	);
	if (input.asking_unit_minor <= opening)
		return say("within_limit", "at_or_below_opening");
	if (opening < 1) return say("over_limit", "above_maximum");
	return say(
		"counter",
		input.asking_unit_minor <= rule.maximum_unit_minor
			? "within_maximum"
			: "above_maximum",
		opening,
	);
}

/** Whether a price the owner paid was above his own limit; null when none applies. */
export function overBuyingLimit(
	input: Parameters<typeof evaluatePurchase>[0],
): boolean | null {
	const judged = evaluatePurchase(input);
	if (judged.decision === "not_judged") return null;
	return judged.decision === "over_limit" || judged.reason === "above_maximum";
}
