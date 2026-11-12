import type { Decision, RequiredTermsView } from "./decision.js";
import {
	bpsOfRoundUp,
	isPositiveInteger,
	mulDivFloor,
	multiplyCents,
} from "./money_math.js";
import { type NegotiationProduct, resolveTerms } from "./negotiation_terms.js";
import type { NegotiationPolicy } from "./policy_schema.js";

export type EvaluateOfferInput = {
	/** null = no active policy */
	policy: NegotiationPolicy | null;
	product: NegotiationProduct;
	quantity: number;
	offered_unit_price_cents: number;
	claimed_conditions: string[];
	bundle_skus: string[];
	/** Earlier counters in this call for this product. */
	prior_rounds: number;
	caller_asked_for_human: boolean;
};

function decision(
	kind: Decision["kind"],
	policy: NegotiationPolicy | null,
	currency: string | null,
	reasons: string[],
	extra: Partial<Decision> = {},
): Decision {
	return {
		kind,
		policy_version: policy?.version ?? null,
		currency,
		concessions: [],
		required_terms: null,
		requires_owner_approval: false,
		reasons,
		speakable: { allowed_amounts_cents: [], allowed_percent_bps: [] },
		...extra,
	};
}

function priced(
	kind: "accept" | "counter",
	policy: NegotiationPolicy,
	input: EvaluateOfferInput,
	unit: number,
	total: number,
	concessions: Decision["concessions"],
	reasons: string[],
): Decision {
	const amounts = new Set<number>([unit, total]);
	const percents = new Set<number>();
	let terms: RequiredTermsView | null = null;
	if (kind === "accept") {
		const source = policy.required_terms;
		terms = { validity_days: source.validity_days };
		if (source.deposit_bps !== undefined) {
			const deposit = bpsOfRoundUp(total, source.deposit_bps);
			terms.deposit_bps = source.deposit_bps;
			percents.add(source.deposit_bps);
			if (deposit !== null) {
				terms.deposit_cents = deposit;
				amounts.add(deposit);
			}
		}
		if (source.tax_note !== undefined) terms.tax_note = source.tax_note;
		if (source.warranty_text !== undefined)
			terms.warranty_text = source.warranty_text;
		if (source.delivery_fee_cents !== undefined) {
			terms.delivery_fee_cents = source.delivery_fee_cents;
			amounts.add(source.delivery_fee_cents);
		}
	}
	return decision(kind, policy, input.product.currency, reasons, {
		unit_price_cents: unit,
		total_cents: total,
		concessions,
		required_terms: terms,
		requires_owner_approval:
			kind === "accept" && policy.approval === "owner_required",
		speakable: {
			allowed_amounts_cents: [...amounts],
			allowed_percent_bps: [...percents],
		},
	});
}

/**
 * Counter-offer step rule. With R = max_counter_rounds and k = prior_rounds (0-based),
 * the ask in round k (k < R) is
 *   target - floor_div((target - floor) * k, R)
 * so round 0 asks the target, later rounds step linearly toward but never reach the
 * floor (rounding favours the seller), and from round R on only an offer at or above
 * the floor is accepted. An offer at or above the current ask is accepted at the offer.
 */
function askForRound(
	target: number,
	floor: number,
	round: number,
	rounds: number,
): number {
	return target - mulDivFloor(target - floor, round, rounds);
}

export function evaluateOffer(input: EvaluateOfferInput): Decision {
	const { policy } = input;
	if (policy === null)
		return decision("disabled", null, null, ["no_active_policy"]);
	const currency = input.product.currency;
	if (input.caller_asked_for_human) {
		return decision("stopped", policy, currency, ["caller_asked_for_human"]);
	}
	const terms = resolveTerms({ ...input, policy });
	if (terms.disabled !== undefined) {
		return decision("disabled", policy, currency, [terms.disabled]);
	}
	if (!isPositiveInteger(input.quantity)) {
		return decision("reject", policy, currency, ["invalid_quantity"]);
	}
	const offer = input.offered_unit_price_cents;
	if (!isPositiveInteger(offer)) {
		return decision("reject", policy, currency, ["invalid_offer"]);
	}

	const escalationReasons: string[] = [];
	if (currency !== policy.currency) escalationReasons.push("currency_mismatch");
	for (const _condition of terms.unknown_conditions) {
		if (!escalationReasons.includes("unknown_condition"))
			escalationReasons.push("unknown_condition");
	}
	const listTotal = multiplyCents(terms.list_cents, input.quantity);
	const offerTotal = multiplyCents(offer, input.quantity);
	if (listTotal === null || offerTotal === null)
		escalationReasons.push("amount_overflow");
	const limits = policy.escalation;
	if (
		limits.quantity_above !== undefined &&
		input.quantity > limits.quantity_above
	) {
		escalationReasons.push("quantity_above_threshold");
	}
	if (
		limits.order_total_cents_above !== undefined &&
		listTotal !== null &&
		listTotal > limits.order_total_cents_above
	) {
		escalationReasons.push("order_total_above_threshold");
	}
	if (
		limits.discount_bps_above !== undefined &&
		offer < terms.list_cents &&
		BigInt(terms.list_cents - offer) * 10_000n >
			BigInt(limits.discount_bps_above) * BigInt(terms.list_cents)
	) {
		escalationReasons.push("discount_above_threshold");
	}
	const escalate = (reasons: string[]) =>
		decision("escalate", policy, currency, reasons, {
			requires_owner_approval: true,
		});
	if (escalationReasons.length > 0) return escalate(escalationReasons);

	const accept = (reason: string) =>
		priced("accept", policy, input, offer, offerTotal ?? 0, terms.concessions, [
			reason,
		]);
	if (offer >= terms.target_cents) return accept("offer_meets_target");
	const rounds = policy.max_counter_rounds;
	if (input.prior_rounds >= rounds) {
		return offer >= terms.floor_cents
			? accept("offer_acceptable_after_rounds")
			: escalate(["rounds_exhausted"]);
	}
	const round = Math.max(0, Math.floor(input.prior_rounds));
	const ask = askForRound(terms.target_cents, terms.floor_cents, round, rounds);
	if (offer >= ask) return accept("offer_meets_ask");
	const askTotal = multiplyCents(ask, input.quantity);
	if (askTotal === null) return escalate(["amount_overflow"]);
	return priced("counter", policy, input, ask, askTotal, terms.concessions, [
		`counter_round_${round + 1}`,
	]);
}

/**
 * The effective floor, for tests and the owner's tooling only. It is deliberately not
 * part of Decision and must never be sent to the model. null when negotiation is
 * disabled for the product.
 */
export function debugEffectiveFloor(input: EvaluateOfferInput): number | null {
	if (input.policy === null) return null;
	const terms = resolveTerms({ ...input, policy: input.policy });
	return terms.disabled === undefined ? terms.floor_cents : null;
}
