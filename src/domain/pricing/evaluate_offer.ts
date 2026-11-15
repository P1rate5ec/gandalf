import type { Decision, RequiredTermsView } from "./decision.js";
import {
	bpsOfRoundUp,
	isQuantity,
	MAX_AMOUNT_MINOR_UNITS,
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
	/** Earlier evaluations of any kind in this call for this product (the cap, R-10). */
	prior_evaluations: number;
	caller_asked_for_human: boolean;
};

/** The floor helpers do not need the per-call counters. */
export type FloorProbeInput = Omit<
	EvaluateOfferInput,
	"prior_evaluations" | "prior_rounds" | "caller_asked_for_human"
> &
	Partial<
		Pick<
			EvaluateOfferInput,
			"prior_evaluations" | "prior_rounds" | "caller_asked_for_human"
		>
	>;

/** Evaluations allowed per (call, product): max_counter_rounds + this. */
export const EVALUATION_CAP_EXTRA = 2;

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
 * Counter-offer ladder (R-10 changed, H-3/F-04). The floor is NEVER an input to it.
 * With L = list price, T = target, R = max_counter_rounds and k = prior counters
 * (0-based, k < R):
 *   ask_k = L - floor((L - T) * (k + 1) / R)
 * so the last round (k = R - 1) asks exactly T, every earlier ask is strictly above T,
 * and every ask is strictly below L whenever (L - T) * (k + 1) >= R (otherwise it is L;
 * rounding favours the seller). When L == T every ask is T. The ladder is fully
 * determined by list, target and R, which are not secret.
 */
export function askForRound(
	list: number,
	target: number,
	round: number,
	rounds: number,
): number {
	if (list <= target || rounds <= 0) return target;
	const step = Math.min(Math.max(0, Math.floor(round)), rounds - 1) + 1;
	return list - mulDivFloor(list - target, step, rounds);
}

/**
 * R-10. Decision order: no policy -> disabled; caller asked for a person -> stopped;
 * evaluation cap (max_counter_rounds + 2 per call and product) -> stopped; product not
 * negotiable -> disabled; invalid input -> reject; escalation thresholds, unknown
 * conditions, currency mismatch -> escalate; misconfigured target (below floor) ->
 * escalate; offer >= target -> accept at the offer, or at the LIST price when the offer
 * is above list (D-026: never above list; reason offer_above_list); offer below
 * target -> counter at ask_k while rounds remain, then escalate. A quantity above
 * MAX_QUANTITY is rejected; an offer above MAX_AMOUNT_MINOR_UNITS, or a line total
 * above it, escalates as amount_overflow, so no proposed total ever passes the money
 * limit. The floor shapes no decision: every offer below the target gets the same
 * response whether it is above or below the floor. It remains a hard assertion: nothing below it is ever accepted.
 */
export function evaluateOffer(input: EvaluateOfferInput): Decision {
	const { policy } = input;
	if (policy === null)
		return decision("disabled", null, null, ["no_active_policy"]);
	const currency = input.product.currency;
	if (input.caller_asked_for_human) {
		return decision("stopped", policy, currency, ["caller_asked_for_human"]);
	}
	const rounds = policy.max_counter_rounds;
	if (
		!Number.isSafeInteger(input.prior_evaluations) ||
		input.prior_evaluations >= rounds + EVALUATION_CAP_EXTRA
	) {
		return decision("stopped", policy, currency, ["evaluation_cap_reached"], {
			requires_owner_approval: true,
		});
	}
	const terms = resolveTerms({ ...input, policy });
	if (terms.disabled !== undefined) {
		return decision("disabled", policy, currency, [terms.disabled]);
	}
	if (!isQuantity(input.quantity)) {
		return decision("reject", policy, currency, ["invalid_quantity"]);
	}
	const offer = input.offered_unit_price_cents;
	if (!Number.isSafeInteger(offer) || offer <= 0) {
		return decision("reject", policy, currency, ["invalid_offer"]);
	}

	const escalationReasons: string[] = [];
	if (currency !== policy.currency) escalationReasons.push("currency_mismatch");
	if (terms.unknown_conditions.length > 0)
		escalationReasons.push("unknown_condition");
	// Every accepted or countered unit price is at most list, so a list total within the
	// money limit bounds every total this function can propose.
	const listTotal = multiplyCents(terms.list_cents, input.quantity);
	if (offer > MAX_AMOUNT_MINOR_UNITS || listTotal === null)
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
	// A target below the floor is a policy error (validatePolicyAgainstCatalog reports
	// it); escalating every offer is the response that does not depend on the floor.
	if (terms.target_below_floor) return escalate(["owner_review_required"]);

	if (offer >= terms.target_cents) {
		// D-026: never above list. The offer is kept on the negotiation event by the
		// service; the proposed price, total, deposit and speakable amounts are list.
		const aboveList = offer > terms.list_cents;
		const unit = aboveList ? terms.list_cents : offer;
		// Hard assertion: target >= floor here, so this never fires; kept so that no
		// future change can accept below the floor.
		if (unit < terms.floor_cents) return escalate(["owner_review_required"]);
		const total = multiplyCents(unit, input.quantity);
		if (total === null) return escalate(["amount_overflow"]);
		return priced(
			"accept",
			policy,
			input,
			unit,
			total,
			terms.concessions,
			aboveList
				? ["offer_meets_target", "offer_above_list"]
				: ["offer_meets_target"],
		);
	}
	const round = Math.max(0, Math.floor(input.prior_rounds));
	if (round >= rounds) return escalate(["rounds_exhausted"]);
	const ask = askForRound(terms.list_cents, terms.target_cents, round, rounds);
	const askTotal = multiplyCents(ask, input.quantity);
	if (askTotal === null) return escalate(["amount_overflow"]);
	return priced("counter", policy, input, ask, askTotal, terms.concessions, [
		`counter_round_${round + 1}`,
	]);
}

/**
 * The effective floor, for tests and the owner's review tooling only. It is
 * deliberately not part of Decision and must never be sent to the model or used to
 * shape anything the caller can observe. null when negotiation is
 * disabled for the product.
 */
export function debugEffectiveFloor(input: FloorProbeInput): number | null {
	if (input.policy === null) return null;
	const terms = resolveTerms({ ...input, policy: input.policy });
	return terms.disabled === undefined ? terms.floor_cents : null;
}

/**
 * Owner-only: whether an offer was below the effective floor, for the offer_review task
 * the owner reads. null when negotiation is disabled for the product. Never put the
 * result in a tool result, its spoken text or anything else the model or caller sees.
 */
export function isOfferBelowFloor(input: FloorProbeInput): boolean | null {
	const floor = debugEffectiveFloor(input);
	return floor === null ? null : input.offered_unit_price_cents < floor;
}
