// r2-money-leads $1 (CORE-3), domain half: one money limit and one quantity limit, defined in
// src/domain/pricing/, equal to what the 32-bit columns hold; arithmetic refuses (never wraps,
// never returns a number above the limit) when an intermediate result passes it.
import { describe, expect, test } from "vitest";
import {
	type EvaluateOfferInput,
	evaluateOffer,
	MAX_AMOUNT_MINOR_UNITS,
	MAX_QUANTITY,
	type NegotiationPolicy,
	parseNegotiationPolicy,
	type QuoteProductInput,
	quoteProduct,
} from "../../../src/domain/pricing/index.js";

/** What a PostgreSQL `integer` column holds (2^31 - 1). */
const INT4_MAX = 2_147_483_647;

const PRODUCT: QuoteProductInput["product"] = {
	sku: "P-1",
	name: "Panel",
	list_price_cents: 0,
	currency: "CAD",
	quantity_on_hand: null,
	is_active: true,
};

function quote(
	overrides: Partial<QuoteProductInput> & { unit?: number } = {},
): ReturnType<typeof quoteProduct> {
	const { unit, ...rest } = overrides;
	return quoteProduct({
		product: { ...PRODUCT, list_price_cents: unit ?? 0 },
		quantity: 1,
		tax: { mode: "included" },
		fees: [],
		...rest,
	});
}

function policy(): NegotiationPolicy {
	const parsed = parseNegotiationPolicy({
		version: 1,
		currency: "USD",
		default_rule: { target_discount_bps: 500, max_discount_bps: 1000 },
		required_terms: { validity_days: 7 },
		approval: "owner_required",
	});
	if (!parsed.ok) throw new Error("fixture policy is invalid");
	return parsed.value;
}

function offer(
	list: number,
	offered: number,
	quantity: number,
): EvaluateOfferInput {
	return {
		policy: policy(),
		product: {
			sku: "A",
			category: "c",
			list_price_cents: list,
			currency: "USD",
		},
		quantity,
		offered_unit_price_cents: offered,
		claimed_conditions: [],
		bundle_skus: [],
		prior_rounds: 0,
		prior_evaluations: 0,
		caller_asked_for_human: false,
	};
}

describe("$1 the limits are defined once, in the pricing domain", () => {
	test("the money limit and the quantity limit equal what an int4 column holds", () => {
		expect(MAX_AMOUNT_MINOR_UNITS).toBe(INT4_MAX);
		expect(MAX_QUANTITY).toBe(INT4_MAX);
	});
});

describe("$1 quoteProduct refuses a total above the money limit", () => {
	test("guard: a total exactly at the limit is quoted", () => {
		const r = quote({ unit: INT4_MAX });
		expect(r).toMatchObject({ ok: true, value: { total_cents: INT4_MAX } });
	});

	test.each([
		["limit times two", INT4_MAX, 2],
		["2^30 times two is limit + 1", 1_073_741_824, 2],
		["$100,000 times 100,000 (tool maximum quantity)", 10_000_000, 100_000],
	])(
		"a unit price times a quantity above the limit is amount_overflow: %s",
		(_n, unit, quantity) => {
			const r = quote({ unit, quantity });
			expect(r).toMatchObject({
				ok: false,
				error: { code: "amount_overflow" },
			});
		},
	);

	test("an order fee that carries the subtotal past the limit is amount_overflow", () => {
		const r = quote({
			unit: INT4_MAX,
			fees: [
				{
					id: "delivery",
					label: "Delivery",
					amount_cents: 1,
					applies_to: "order",
					currency: "CAD",
				},
			],
		});
		expect(r).toMatchObject({ ok: false, error: { code: "amount_overflow" } });
	});

	test("a per-unit fee whose product with the quantity passes the limit is amount_overflow", () => {
		const r = quote({
			unit: 0,
			quantity: 2,
			fees: [
				{
					id: "eco",
					label: "Eco fee",
					amount_cents: 1_073_741_824,
					applies_to: "unit",
					currency: "CAD",
				},
			],
		});
		expect(r).toMatchObject({ ok: false, error: { code: "amount_overflow" } });
	});

	test("added tax that carries the total past the limit is amount_overflow", () => {
		const r = quote({
			unit: INT4_MAX - 100,
			tax: { mode: "added", rate_bps: 1300 },
		});
		expect(r).toMatchObject({ ok: false, error: { code: "amount_overflow" } });
	});

	test("a quantity above the quantity limit is invalid_quantity even when every amount is zero", () => {
		expect(quote({ unit: 0, quantity: INT4_MAX })).toMatchObject({ ok: true });
		expect(quote({ unit: 0, quantity: INT4_MAX + 1 })).toMatchObject({
			ok: false,
			error: { code: "invalid_quantity" },
		});
	});
});

describe("$1 evaluateOffer never proposes a total above the money limit", () => {
	test("guard: an accept exactly at the limit keeps its total", () => {
		const d = evaluateOffer(offer(INT4_MAX, INT4_MAX, 1));
		expect(d.kind).toBe("accept");
		expect(d.total_cents).toBe(INT4_MAX);
	});

	test("an offer at target whose total passes the limit escalates as amount_overflow", () => {
		const d = evaluateOffer(offer(2_000_000_000, 2_000_000_000, 2));
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("amount_overflow");
		expect(d.total_cents).toBeUndefined();
	});

	test("a counter whose total passes the limit escalates as amount_overflow", () => {
		const d = evaluateOffer(offer(2_000_000_000, 1_000_000_000, 2));
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("amount_overflow");
		expect(d.unit_price_cents).toBeUndefined();
	});

	test("a quantity above the quantity limit is never accepted or countered", () => {
		const d = evaluateOffer(offer(1, 1, INT4_MAX + 1));
		expect(["reject", "escalate"]).toContain(d.kind);
		expect(d.unit_price_cents).toBeUndefined();
		expect(d.total_cents).toBeUndefined();
	});
});

// Reviewer mutations M10, M11, M13: the defensive over-limit checks, pinned at the domain,
// where they are reachable as pure functions (the tool refuses earlier on the live path).
describe("$1 defensive checks: an over-limit input is amount_overflow, never another outcome", () => {
	test("M10: evaluateOffer with an offer above the limit escalates as amount_overflow", () => {
		const d = evaluateOffer(offer(10_000, INT4_MAX + 1, 1));
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("amount_overflow");
		expect(d.unit_price_cents).toBeUndefined();
	});

	test("M11: quoteProduct with a unit price above the limit is amount_overflow, not price_unknown", () => {
		expect(quote({ unit: INT4_MAX + 1 })).toMatchObject({
			ok: false,
			error: { code: "amount_overflow" },
		});
	});

	test("M13: quoteProduct with a fee amount above the limit is amount_overflow, not invalid_fee", () => {
		const r = quote({
			unit: 0,
			fees: [
				{
					id: "delivery",
					label: "Delivery",
					amount_cents: INT4_MAX + 1,
					applies_to: "order",
					currency: "CAD",
				},
			],
		});
		expect(r).toMatchObject({ ok: false, error: { code: "amount_overflow" } });
	});
});
