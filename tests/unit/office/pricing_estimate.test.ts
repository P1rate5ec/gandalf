import { describe, expect, test } from "vitest";
import {
	parseDecimalMoney,
	parseQuantity,
	priceDocument,
	priceLine,
} from "../../../src/domain/pricing/estimate.js";

const line = (over: Partial<Parameters<typeof priceLine>[0]> = {}) =>
	priceLine({ quantity: "1", unit_minor: 100, markup_bps: 0, ...over });

describe("quantities are exact decimals", () => {
	test.each([
		["1", "1"],
		["2.5", "2.5"],
		["0.0001", "0.0001"],
		["012.500", "12.5"],
		["99999999.9999", "99999999.9999"],
	])("%s", (given, kept) => {
		expect(parseQuantity(given)).toEqual({ ok: true, value: kept });
	});
	test.each([
		"",
		"0",
		"0.00",
		"-1",
		"1e3",
		"1.23456",
		"100000000",
		".5",
		"5.",
		"1,5",
		"NaN",
		" 1",
	])("refuses %j", (given) => {
		expect(parseQuantity(given).ok).toBe(false);
	});
});

describe("a decimal amount becomes whole minor units, exactly", () => {
	test.each([
		["12", 1200],
		["12.5", 1250],
		["12.05", 1205],
		["0", 0],
		["21474836.47", 2147483647],
	])("%s", (given, minor) => {
		expect(parseDecimalMoney(given)).toEqual({ ok: true, value: minor });
	});
	test.each(["", "-1", "1.005", "1,200", "$5", "1e2", "21474836.48", "abc"])(
		"refuses %j",
		(given) => {
			expect(parseDecimalMoney(given).ok).toBe(false);
		},
	);
});

describe("a line", () => {
	test("quantity times price, with the markup, rounded once, half up", () => {
		expect(line({ quantity: "2.5", unit_minor: 1999 })).toEqual({
			ok: true,
			value: 4998,
		});
		expect(line({ quantity: "3", unit_minor: 1000, markup_bps: 1500 })).toEqual(
			{
				ok: true,
				value: 3450,
			},
		);
		// 0.5 of 1 cent rounds up; 0.4999 does not.
		expect(line({ quantity: "0.5", unit_minor: 1 })).toEqual({
			ok: true,
			value: 1,
		});
		expect(line({ quantity: "0.4999", unit_minor: 1 })).toEqual({
			ok: true,
			value: 0,
		});
	});
	test("no floating point on large numbers, and nothing past the money limit", () => {
		expect(line({ quantity: "3", unit_minor: 700000001 })).toEqual({
			ok: true,
			value: 2100000003,
		});
		expect(line({ quantity: "4", unit_minor: 700000001 }).ok).toBe(false);
	});
	test("a markup out of range, a negative or a fractional price is refused", () => {
		expect(line({ markup_bps: -1 }).ok).toBe(false);
		expect(line({ markup_bps: 1.5 }).ok).toBe(false);
		expect(line({ markup_bps: 100_001 }).ok).toBe(false);
		expect(line({ unit_minor: -1 }).ok).toBe(false);
		expect(line({ unit_minor: 1.5 }).ok).toBe(false);
	});
});

describe("a document", () => {
	const lines = [
		{ amount_minor: 10_000, tax_class: "standard" as const },
		{ amount_minor: 2_000, tax_class: "exempt" as const },
	];
	test("unknown tax: the total leaves tax out and says so", () => {
		expect(priceDocument(lines, { mode: "unknown" })).toEqual({
			ok: true,
			value: {
				subtotal_minor: 12_000,
				tax_status: "unknown",
				tax_rate_bps: null,
				tax_minor: null,
				total_minor: 12_000,
			},
		});
	});
	test("added tax: on the standard lines only, half up", () => {
		expect(
			priceDocument(lines, { mode: "added", rate_bps: 1300 }),
		).toMatchObject({
			ok: true,
			value: { tax_minor: 1300, total_minor: 13_300, tax_rate_bps: 1300 },
		});
		expect(
			priceDocument([{ amount_minor: 50, tax_class: "standard" }], {
				mode: "added",
				rate_bps: 1300,
			}),
		).toMatchObject({ ok: true, value: { tax_minor: 7 } });
	});
	test("included tax adds nothing", () => {
		expect(priceDocument(lines, { mode: "included" })).toMatchObject({
			ok: true,
			value: { tax_status: "included", tax_minor: null, total_minor: 12_000 },
		});
	});
	test("no lines, an added tax with no rate, and an overflow are refused", () => {
		expect(priceDocument([], { mode: "unknown" }).ok).toBe(false);
		expect(priceDocument(lines, { mode: "added" }).ok).toBe(false);
		expect(
			priceDocument(
				[
					{ amount_minor: 2_147_483_647, tax_class: "standard" },
					{ amount_minor: 1, tax_class: "standard" },
				],
				{ mode: "unknown" },
			).ok,
		).toBe(false);
	});
});
