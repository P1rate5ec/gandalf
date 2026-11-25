import { expect, test } from "vitest";
import { computeSale, marginOf } from "../../../src/domain/pricing/index.js";

const sale = (tax: Parameters<typeof computeSale>[0]["tax"], over = {}) =>
	computeSale({ quantity: 2, unit_price_minor: 5000, tax, ...over });

test("tax added on top, inside, or unknown: a total is never guessed", () => {
	expect(sale({ mode: "added", rate_bps: 1300 })).toEqual({
		subtotal_minor: 10000,
		tax_mode: "added",
		tax_rate_bps: 1300,
		tax_minor: 1300,
		total_minor: 11300,
		net_minor: 10000,
	});
	expect(sale({ mode: "included", rate_bps: 1300 })).toMatchObject({
		tax_minor: 1150,
		total_minor: 10000,
		net_minor: 8850,
	});
	expect(sale({ mode: "included" })).toMatchObject({
		tax_minor: null,
		total_minor: 10000,
		net_minor: null,
	});
	expect(sale({ mode: "unknown" })).toMatchObject({
		subtotal_minor: 10000,
		tax_minor: null,
		total_minor: null,
		net_minor: null,
	});
});

test("out of range is refused, never wrapped", () => {
	const tax = { mode: "unknown" } as const;
	expect(sale(tax, { quantity: 0 })).toBeNull();
	expect(sale(tax, { unit_price_minor: -1 })).toBeNull();
	expect(sale(tax, { unit_price_minor: 2_000_000_000 })).toBeNull();
	expect(sale({ mode: "added" })).toBeNull();
	expect(
		sale(
			{ mode: "added", rate_bps: 10000 },
			{ unit_price_minor: 1_000_000_000 },
		),
	).toBeNull();
});

test("a margin needs both sides", () => {
	expect(marginOf(10000, 4000)).toBe(6000);
	expect(marginOf(4000, 10000)).toBe(-6000);
	expect(marginOf(null, 1)).toBeNull();
	expect(marginOf(1, null)).toBeNull();
});
