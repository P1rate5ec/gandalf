import { describe, expect, it } from "vitest";
import {
	formatAddressForSpeech,
	normalizeAddress,
	normalizeName,
} from "../../../src/domain/contact/index.js";

describe("normalizeName", () => {
	const okCases: [string, string][] = [
		["  John   Smith ", "John Smith"],
		["JOHN SMITH", "John Smith"],
		["john smith", "John Smith"],
		["mary-jane o'brien", "Mary-Jane O'Brien"],
		["Jo McDonald", "Jo McDonald"],
		["iPhone Guy", "iPhone Guy"],
	];
	it.each(okCases)("normalizes %j", (input, expected) => {
		expect(normalizeName(input)).toEqual({ ok: true, value: expected });
	});

	const bad = [
		"",
		"   ",
		"John 3rd",
		"www.evil.com",
		"http://x.y",
		"a@b.com",
		"x".repeat(121),
	];
	it.each(bad)("rejects %j", (input) => {
		const result = normalizeName(input);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe("invalid_name");
	});
});

describe("normalizeAddress", () => {
	it("trims and collapses whitespace, keeping free text", () => {
		expect(normalizeAddress("  1234   Main  St,\n Springfield ")).toEqual({
			ok: true,
			value: "1234 Main St, Springfield",
		});
	});
	it.each(["", "  ", "x".repeat(301)])("rejects %j", (input) => {
		const result = normalizeAddress(input);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe("invalid_address");
	});
	it("accepts exactly 300 characters", () => {
		expect(normalizeAddress("x".repeat(300)).ok).toBe(true);
	});
});

describe("formatAddressForSpeech", () => {
	const cases: [string, string][] = [
		["1234 Main Street", "1 2 3 4 Main Street"],
		["12 Oak Ave, Apt 4", "12 Oak Ave, Apt 4"],
		["90210 Beverly Hills 123", "9 0 2 1 0 Beverly Hills 123"],
	];
	it.each(cases)("speaks %j", (input, expected) => {
		expect(formatAddressForSpeech(input)).toBe(expected);
	});
});
