import { describe, expect, test } from "vitest";
import {
	evaluateOffer,
	type NegotiationPolicy,
	parseNegotiationPolicy,
	summarizeProposedAgreement,
} from "../../../src/domain/pricing/index.js";

function policy(approval: string): NegotiationPolicy {
	const r = parseNegotiationPolicy({
		version: 2,
		currency: "USD",
		default_rule: {
			target_discount_bps: 400,
			max_discount_bps: 1000,
			conditions: [{ id: "pickup", extra_discount_bps: 300 }],
		},
		required_terms: {
			deposit_bps: 2500,
			tax_note: "Plus applicable tax.",
			delivery_fee_cents: 4000,
			warranty_text: "One year.",
			validity_days: 7,
		},
		approval,
	});
	if (!r.ok) throw new Error("fixture");
	return r.value;
}
const product = {
	sku: "CP-1",
	name: "Cedar post",
	category: "lumber",
	list_price_cents: 10_000,
	currency: "USD",
};
function decide(approval: string, offered = 9600) {
	return evaluateOffer({
		policy: policy(approval),
		product,
		quantity: 3,
		offered_unit_price_cents: offered,
		claimed_conditions: ["pickup"],
		bundle_skus: [],
		prior_rounds: 0,
		prior_evaluations: 0,
		caller_asked_for_human: false,
	});
}

describe("summarizeProposedAgreement", () => {
	test("lists price, quantity, total, deposit, delivery, tax note, warranty, validity, approval", () => {
		const text = summarizeProposedAgreement(
			decide("owner_required"),
			product,
			3,
		);
		expect(text).toContain("3");
		expect(text).toContain("Cedar post");
		expect(text).toContain("$96.00");
		expect(text).toContain("$288.00");
		expect(text).toContain("$72.00");
		expect(text).toContain("25%");
		expect(text).toContain("$40.00");
		expect(text).toContain("Plus applicable tax.");
		expect(text).toContain("One year.");
		expect(text).toContain("7 days");
		expect(text).toContain("pickup");
		expect(text).toContain("subject to owner approval");
	});
	test("no owner-approval sentence when approval is automatic", () => {
		const text = summarizeProposedAgreement(
			decide("auto_within_policy"),
			product,
			3,
		);
		expect(text).not.toContain("subject to owner approval");
		expect(text).toContain("$288.00");
	});
	test("is deterministic", () => {
		const d = decide("owner_required");
		expect(summarizeProposedAgreement(d, product, 3)).toBe(
			summarizeProposedAgreement(d, product, 3),
		);
	});
	test("states plainly when there is no price to summarise", () => {
		const d = decide("owner_required", 1);
		expect(d.kind).toBe("counter");
		expect(summarizeProposedAgreement(d, product, 3)).toMatch(/no agreement/i);
	});
	test("omits terms that are not configured", () => {
		const r = parseNegotiationPolicy({
			version: 1,
			currency: "USD",
			default_rule: { max_discount_bps: 1000 },
			required_terms: { validity_days: 1 },
			approval: "owner_required",
		});
		if (!r.ok) throw new Error("fixture");
		const d = evaluateOffer({
			policy: r.value,
			product,
			quantity: 1,
			offered_unit_price_cents: 10_000,
			claimed_conditions: [],
			bundle_skus: [],
			prior_rounds: 0,
			prior_evaluations: 0,
			caller_asked_for_human: false,
		});
		const text = summarizeProposedAgreement(d, product, 1);
		expect(text).not.toMatch(/deposit|warranty|delivery/i);
		expect(text).toContain("1 day");
	});
});
