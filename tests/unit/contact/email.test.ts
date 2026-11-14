import { describe, expect, it } from "vitest";
import {
	formatEmailForSpeech,
	normalizeEmail,
} from "../../../src/domain/contact/index.js";
import { expectErr } from "../../support/narrow.js";

describe("normalizeEmail", () => {
	const okCases: [string, string][] = [
		["john.smith@example.com", "john.smith@example.com"],
		["  John.Smith@EXAMPLE.COM ", "John.Smith@example.com"],
		["john dot smith at example dot com", "john.smith@example.com"],
		["john underscore smith at example dot com", "john_smith@example.com"],
		["john dash smith at example dot com", "john-smith@example.com"],
		["john hyphen smith at Example dot Com", "john-smith@example.com"],
		["j o h n at example dot com", "john@example.com"],
		["jane at my-shop dot co dot uk", "jane@my-shop.co.uk"],
	];
	it.each(okCases)("normalizes %j", (input, expected) => {
		expect(normalizeEmail(input)).toEqual({ ok: true, value: expected });
	});

	const bad = [
		"",
		"john",
		"john@",
		"@example.com",
		"john@example",
		"john smith@example.com",
		"a@b@c.com",
	];
	it.each(bad)("rejects %j", (input) => {
		const result = normalizeEmail(input);
		expect(expectErr(result).error.code).toBe("invalid_email");
	});
});

describe("formatEmailForSpeech", () => {
	const cases: [string, string][] = [
		["john.smith@example.com", "j o h n dot s m i t h at example dot com"],
		["a_b-c+d@gmail.com", "a underscore b dash c plus d at gmail dot com"],
		["bob99@xy-2.org", "b o b 9 9 at x y dash 2 dot org"],
	];
	it.each(cases)("speaks %s", (input, expected) => {
		expect(formatEmailForSpeech(input)).toBe(expected);
	});

	it("spells an all-letter domain label holding a listed substring; other labels stay words", () => {
		expect(formatEmailForSpeech("a@freegift.ca")).toBe(
			"a at f r e e g i f t dot ca",
		);
		expect(formatEmailForSpeech("a@gmail.com")).toBe("a at gmail dot com");
		// Every substring of SPELLED_DOMAIN_SUBSTRINGS (task 4 brief).
		for (const part of [
			"free",
			"charge",
			"cost",
			"discount",
			"waiv",
			"complimentary",
			"gratis",
			"rebate",
			"bogo",
			"gift",
		]) {
			const label = `my${part}`;
			expect(formatEmailForSpeech(`a@${label}.ca`), label).toBe(
				`a at ${label.split("").join(" ")} dot ca`,
			);
		}
	});
});
