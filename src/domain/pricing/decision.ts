import type { NegotiationDecisionKind } from "../shared/enums.js";
import type { Concession } from "./negotiation_terms.js";

export type RequiredTermsView = {
	deposit_bps?: number;
	deposit_cents?: number;
	tax_note?: string;
	delivery_fee_cents?: number;
	warranty_text?: string;
	validity_days: number;
};

/**
 * Result of one negotiation evaluation. By construction it carries no floor, minimum
 * price or maximum discount; those exist only inside negotiation_terms.ts.
 */
export type Decision = {
	kind: NegotiationDecisionKind;
	policy_version: number | null;
	currency: string | null;
	unit_price_cents?: number;
	total_cents?: number;
	concessions: Concession[];
	/** Attached to every accept; null otherwise. */
	required_terms: RequiredTermsView | null;
	/** An accept is a PROPOSED agreement; true when the owner must approve it. */
	requires_owner_approval: boolean;
	reasons: string[];
	speakable: { allowed_amounts_cents: number[]; allowed_percent_bps: number[] };
};
