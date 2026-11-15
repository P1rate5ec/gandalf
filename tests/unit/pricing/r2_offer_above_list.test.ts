// r2-money-leads $4 (CORE-4), domain half: an offer above the list price is accepted at the
// LIST price, never at the offered price, and the decision records that the offer exceeded list.
import { describe, expect, test } from "vitest";
import {
	type EvaluateOfferInput,
	evaluateOffer,
	type NegotiationPolicy,
	parseNegotiationPolicy,
	summarizeProposedAgreement,
} from "../../../src/domain/pricing/index.js";

const LIST = 10_000;
const QUANTITY = 3;
const PRODUCT = {
	sku: "CP-1",
	name: "Cedar post",
	category: "lumber",
	list_price_cents: LIST,
	currency: "USD",
};

function policy(approval: "owner_required" | "auto_within_policy") {
	const parsed = parseNegotiationPolicy({
		version: 4,
		currency: "USD",
		default_rule: { target_discount_bps: 500, max_discount_bps: 1000 },
		required_terms: {
			deposit_bps: 2500,
			delivery_fee_cents: 4000,
			validity_days: 7,
		},
		approval,
	});
	if (!parsed.ok) throw new Error("fixture policy is invalid");
	return parsed.value;
}

function input(
	offered: number,
	p: NegotiationPolicy | null = policy("owner_required"),
): EvaluateOfferInput {
	return {
		policy: p,
		product: PRODUCT,
		quantity: QUANTITY,
		offered_unit_price_cents: offered,
		claimed_conditions: [],
		bundle_skus: [],
		prior_rounds: 0,
		prior_evaluations: 0,
		caller_asked_for_human: false,
	};
}

const ABOVE = [
	["one minor unit above list", LIST + 1],
	["ten times list", LIST * 10],
	["at the money limit", 2_147_483_647],
] as const;

describe("$4 an offer above list is accepted at the list price", () => {
	test.each(ABOVE)(
		"%s: unit and total are the list price, never the offer",
		(_n, offered) => {
			const d = evaluateOffer(input(offered));
			expect(d.kind).toBe("accept");
			expect(d.unit_price_cents).toBe(LIST);
			expect(d.total_cents).toBe(LIST * QUANTITY);
			expect(d.requires_owner_approval).toBe(true);
		},
	);

	test.each(ABOVE)(
		"%s: the decision records that the offer exceeded list",
		(_n, offered) => {
			expect(evaluateOffer(input(offered)).reasons).toContain(
				"offer_above_list",
			);
		},
	);

	test.each(ABOVE)(
		"%s: the deposit is computed on the list total",
		(_n, offered) => {
			const d = evaluateOffer(input(offered));
			// 25% of 30,000, rounded up.
			expect(d.required_terms?.deposit_cents).toBe(7_500);
		},
	);

	test.each(ABOVE)(
		"%s: only list amounts are speakable, never the offer",
		(_n, offered) => {
			const d = evaluateOffer(input(offered));
			expect(d.speakable.allowed_amounts_cents).toContain(LIST);
			expect(d.speakable.allowed_amounts_cents).toContain(LIST * QUANTITY);
			expect(d.speakable.allowed_amounts_cents).not.toContain(offered);
			expect(d.speakable.allowed_amounts_cents).not.toContain(
				offered * QUANTITY,
			);
		},
	);

	test("one minor unit above list: the spoken agreement names the list price", () => {
		const text = summarizeProposedAgreement(
			evaluateOffer(input(LIST + 1)),
			PRODUCT,
			QUANTITY,
		);
		expect(text).toContain("at $100.00 each, for a total of $300.00");
		expect(text).not.toContain("$100.01");
		expect(text).not.toContain("$300.03");
	});

	test("an auto-within-policy approval also accepts at list, not at the offer", () => {
		const d = evaluateOffer(input(LIST * 10, policy("auto_within_policy")));
		expect(d.kind).toBe("accept");
		expect(d.unit_price_cents).toBe(LIST);
		expect(d.requires_owner_approval).toBe(false);
	});
});

describe("$4 guards: unchanged behaviour", () => {
	test("an offer exactly at list is accepted at list and is not flagged", () => {
		const d = evaluateOffer(input(LIST));
		expect(d.kind).toBe("accept");
		expect(d.unit_price_cents).toBe(LIST);
		expect(d.total_cents).toBe(LIST * QUANTITY);
		expect(d.reasons).toEqual(["offer_meets_target"]);
	});

	test.each(ABOVE)(
		"with no active policy, %s is still disabled with no price",
		(_n, offered) => {
			const d = evaluateOffer(input(offered, null));
			expect(d.kind).toBe("disabled");
			expect(d.reasons).toEqual(["no_active_policy"]);
			expect(d.unit_price_cents).toBeUndefined();
			expect(d.total_cents).toBeUndefined();
			expect(d.requires_owner_approval).toBe(false);
		},
	);
});
