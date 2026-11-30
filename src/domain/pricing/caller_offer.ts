import type { Decision } from "./decision.js";
import { type EvaluateOfferInput, evaluateOffer } from "./evaluate_offer.js";

/** Escalation reason: the owner decides every price change (D-145). */
export const OWNER_DECIDES_REASON = "owner_decides";

/**
 * D-145 (test-day F-7): what a caller's offer may lead to on a call. It wraps the R-10
 * decision (evaluateOffer, unchanged, which still computes the counter ladder) with the
 * policy's approval mode:
 * - approval `auto_within_policy`: the R-10 decision as is (counters allowed);
 * - approval `owner_required`: a counter becomes an escalation (reason owner_decides)
 *   that carries NO price, so nothing but the caller's offer or the list price is said
 *   and the owner decides; an accept stays a proposal the owner confirms (D-017);
 * - no active policy, or the product not negotiable (`disabled`): no price is negotiated
 *   and the offer is passed to the owner, so it requires owner approval.
 * Deterministic: the same input gives the same decision; no randomness, no model figure.
 */
export function evaluateCallerOffer(input: EvaluateOfferInput): Decision {
	const decided = evaluateOffer(input);
	if (decided.kind === "disabled")
		return { ...decided, requires_owner_approval: true };
	if (
		decided.kind === "counter" &&
		input.policy?.approval !== "auto_within_policy"
	) {
		return {
			kind: "escalate",
			policy_version: decided.policy_version,
			currency: decided.currency,
			concessions: [],
			required_terms: null,
			requires_owner_approval: true,
			reasons: ["offer_below_target", OWNER_DECIDES_REASON],
			speakable: { allowed_amounts_cents: [], allowed_percent_bps: [] },
		};
	}
	return decided;
}
