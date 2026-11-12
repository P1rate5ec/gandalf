import { describe, expect, it } from "vitest";
import {
	formatPhoneForSpeech,
	normalizePhone,
} from "../../../src/domain/contact/index.js";

describe("normalizePhone", () => {
	const okCases: [string, string, string | null, string | null][] = [
		["(212) 555-0123", "US", "+12125550123", null],
		["+1 202 555 0173", "US", "+12025550173", null],
		["212.555.0123 ext 5", "US", "+12125550123", "5"],
		["212-555-0123 x 42", "US", "+12125550123", "42"],
		["212 555 0123 extension 7", "US", "+12125550123", "7"],
		["+44 20 7946 0958", "US", "+442079460958", null],
		["07911 123456", "GB", "+447911123456", null],
	];
	it.each(okCases)(
		"accepts %s (country %s)",
		(input, country, e164, extension) => {
			const result = normalizePhone(input, country);
			expect(result).toEqual({ ok: true, value: { e164, extension } });
		},
	);

	it("accepts a leading plus with no default country", () => {
		const result = normalizePhone("+1 202 555 0173", null);
		expect(result).toEqual({
			ok: true,
			value: { e164: "+12025550173", extension: null },
		});
	});

	it("never guesses a country: returns country_unknown with cleaned digits", () => {
		const result = normalizePhone("(212) 555-0123", null);
		expect(result).toEqual({
			ok: false,
			error: {
				code: "country_unknown",
				message: expect.any(String),
				digits: "2125550123",
			},
		});
	});

	const invalid: [string, string | null][] = [
		["", "US"],
		["abc", "US"],
		["123", "US"],
		["(555) 010-1234", "US"],
		["+999 1234", null],
	];
	it.each(invalid)("rejects %j as invalid_phone", (input, country) => {
		const result = normalizePhone(input, country);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe("invalid_phone");
	});

	it("rejects an unknown default country code as invalid_phone", () => {
		const result = normalizePhone("2125550123", "ZZ");
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe("invalid_phone");
	});
});

describe("formatPhoneForSpeech", () => {
	const cases: [string, string][] = [
		["+15550101234", "5 5 5, 0 1 0, 1 2 3 4"],
		["5550101234", "5 5 5, 0 1 0, 1 2 3 4"],
		["15550101234", "5 5 5, 0 1 0, 1 2 3 4"],
		["+442079460958", "plus 4 4 2, 0 7 9, 4 6 0, 9 5 8"],
		["+447911123456", "plus 4 4 7, 9 1 1, 1 2 3, 4 5 6"],
		["(212) 555-0123", "2 1 2, 5 5 5, 0 1 2 3"],
	];
	it.each(cases)("speaks %s", (input, expected) => {
		expect(formatPhoneForSpeech(input)).toBe(expected);
	});

	it("only emits digits, spaces, commas and the word plus", () => {
		for (const input of [
			"+15550101234",
			"+442079460958",
			"212-555-0123",
			"+4915112345678",
		]) {
			expect(formatPhoneForSpeech(input)).toMatch(/^(?:plus |[0-9 ,])+$/);
		}
	});
});
