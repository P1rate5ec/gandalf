import { expect, test } from "vitest";
import { unitOfTotal } from "../../../src/domain/pricing/index.js";
import {
	namesOtherCurrency,
	statesAmount,
} from "../../../src/domain/resale/offer_text.js";
import { composeReply } from "../../../src/domain/resale/replies.js";

test("an offer counts only when its amount stands in the buyer's own words", () => {
	for (const [text, amount] of [
		["would you take $80?", 8000],
		["80?", 8000],
		["I can do 1,250.50 today", 125050],
		["eighty dollars cash", 8000],
		["how about eighty", 8000],
	] as const)
		expect(statesAmount(text, amount), text).toBe(true);
	for (const [text, amount] of [
		["would you take $80?", 7000],
		["is it available?", 8000],
		["call me at 4165550180", 8000],
		["18000", 8000],
	] as const)
		expect(statesAmount(text, amount), text).toBe(false);
});

test("another currency in the words is not this product's", () => {
	expect(namesOtherCurrency("80 USD", "CAD")).toBe(true);
	expect(namesOtherCurrency("80 US dollars", "CAD")).toBe(true);
	expect(namesOtherCurrency("€80", "CAD")).toBe(true);
	expect(namesOtherCurrency("80 euros", "CAD")).toBe(true);
	expect(namesOtherCurrency("$80 CAD", "CAD")).toBe(false);
	expect(namesOtherCurrency("bucks, 80", "CAD")).toBe(false);
});

test("a total is judged as its share per unit, rounded down", () => {
	expect(unitOfTotal(10000, 3)).toBe(3333);
	expect(unitOfTotal(-1, 3)).toBeNull();
	expect(unitOfTotal(100, 0)).toBeNull();
});

const product = { sku: "S", name: "Oak chair" };
const base = {
	policy_version: 1,
	currency: "CAD",
	concessions: [],
	required_terms: null,
	requires_owner_approval: false,
	reasons: [],
	speakable: { allowed_amounts_cents: [], allowed_percent_bps: [] },
};

test("replies are written by code: only a counter or an accepted amount is ever stated", () => {
	const of = (kind: string, extra = {}) =>
		composeReply({
			kind: "offer",
			product,
			quantity: 2,
			decision: { ...base, kind, ...extra } as never,
		});
	const dull = of("escalate");
	for (const kind of ["disabled", "stopped", "reject"])
		expect(of(kind)).toBe(dull);
	expect(dull).not.toMatch(/\d/);
	const counter = of("counter", {
		unit_price_cents: 11000,
		total_cents: 22000,
	});
	expect(counter).toContain("$110.00");
	expect(counter).toContain("$220.00");
	expect(counter).toMatch(/not final until/);
	const accept = of("accept", {
		unit_price_cents: 10000,
		total_cents: 20000,
		required_terms: { validity_days: 2 },
	});
	expect(accept).toContain("$100.00");
	expect(accept).toMatch(/not final until/);
	expect(
		composeReply({
			kind: "inquiry",
			product,
			price_minor: 12000,
			currency: "CAD",
			for_sale: 1,
		}),
	).toContain("$120.00 CAD");
	expect(
		composeReply({
			kind: "inquiry",
			product,
			price_minor: null,
			currency: null,
			for_sale: 1,
		}),
	).not.toMatch(/\d/);
	expect(
		composeReply({
			kind: "inquiry",
			product,
			price_minor: 12000,
			currency: "CAD",
			for_sale: 0,
		}),
	).toMatch(/not available/);
});
