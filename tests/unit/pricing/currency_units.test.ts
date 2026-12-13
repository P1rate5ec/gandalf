// A currency's minor unit: how many decimals its integer minor units stand for (never a float).
import { describe, expect, test } from "vitest";
import {
	minorDigits,
	minorToDecimal,
	OFFICE_LEDGER_DIGITS,
	officeLedgerDecimal,
} from "../../../src/domain/pricing/currency_units.js";

describe("minor digits", () => {
	test.each([
		["CAD", 2],
		["USD", 2],
		["EUR", 2],
		["JPY", 0],
		["KRW", 0],
		["KWD", 3],
		["BHD", 3],
	])("%s has %i", (currency, digits) => {
		expect(minorDigits(currency)).toBe(digits);
	});
	test("a code that is no currency is unknown", () => {
		for (const bad of ["", "cad", "CA", "CADX", "12$", "XYZ1"])
			expect(minorDigits(bad)).toBeUndefined();
	});
});

describe("minor units as decimal words, exact", () => {
	test.each([
		[250_001, "CAD", "2500.01"],
		[5, "CAD", "0.05"],
		[0, "CAD", "0.00"],
		[-1_234, "CAD", "-12.34"],
		[500, "JPY", "500"],
		[1_234, "KWD", "1.234"],
		[1, "KWD", "0.001"],
		[Number.MAX_SAFE_INTEGER, "CAD", "90071992547409.91"],
	])("%i %s is %s", (minor, currency, words) => {
		expect(minorToDecimal(minor, currency)).toBe(words);
	});
	test("refuses what is not integer minor units or a currency", () => {
		expect(minorToDecimal(10.5, "CAD")).toBeUndefined();
		expect(minorToDecimal(Number.NaN, "CAD")).toBeUndefined();
		expect(minorToDecimal(Number.MAX_SAFE_INTEGER + 2, "CAD")).toBeUndefined();
		expect(minorToDecimal(100, "nope")).toBeUndefined();
	});
});

// Review n3 (2026-12-13): the office ledger's words are decided here, not in a route.
describe("officeLedgerDecimal", () => {
	test("hundredths only, exactly, by integer arithmetic", () => {
		expect(OFFICE_LEDGER_DIGITS).toBe(2);
		expect(officeLedgerDecimal(250001, "CAD")).toBe("2500.01");
		expect(officeLedgerDecimal(5, "USD")).toBe("0.05");
		expect(officeLedgerDecimal(0, "CAD")).toBe("0.00");
	});

	test("refuses a currency whose minor unit is not a hundredth, or what is not money", () => {
		expect(officeLedgerDecimal(500, "JPY")).toBeUndefined();
		expect(officeLedgerDecimal(1234, "KWD")).toBeUndefined();
		expect(officeLedgerDecimal(100, "XYZ")).toBeUndefined();
		expect(officeLedgerDecimal(1.5, "CAD")).toBeUndefined();
		expect(
			officeLedgerDecimal(Number.MAX_SAFE_INTEGER + 2, "CAD"),
		).toBeUndefined();
	});
});
