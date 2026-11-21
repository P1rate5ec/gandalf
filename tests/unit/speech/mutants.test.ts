import { describe, expect, test } from "vitest";
import { resolveSpeechOptions } from "../../../src/domain/speech/index.js";
import { noteKinds, render, say } from "./support.js";

/**
 * One pin for each mutant that survived the review (SPR-29). The name is the review's number;
 * each test fails when that mutation is applied (recorded in the fix-round report).
 */

describe("pins for the review's surviving mutants", () => {
	test("M02: the British 'and' joins a last group under one hundred", () => {
		expect(say("1,050", { hundredsAnd: true })).toBe("one thousand and fifty");
	});

	test("M08: minus zero is zero", () => {
		expect(say("-$0.00")).toBe("zero dollars");
	});

	test("M10: decimals said with 'point' take the plural", () => {
		const currencies = {
			KWD: { major: { one: "dinar", other: "dinars" }, minorDigits: 3 },
		};
		expect(say("KWD 1.500", { currencies })).toBe(
			"one point five zero zero dinars",
		);
	});

	test("M11: only a known code after a symbol amount decides the currency", () => {
		expect(say("$5.00 ABC")).toBe("five dollars ABC");
	});

	test("M19: the leap-century rule", () => {
		expect(say("2100-02-29")).toBe("2100-02-29");
		expect(noteKinds("2100-02-29")).toEqual(["invalid_value"]);
		expect(say("2000-02-29")).toBe("February twenty-ninth, two thousand");
	});

	test("M20: a year after a bare space from 1900", () => {
		expect(say("November 17 1999")).toBe(
			"November seventeenth, nineteen ninety-nine",
		);
	});

	test("M21: 'due' announces a date", () => {
		expect(say("due 11/21.", { dateOrder: "month_day" })).toBe(
			"due November twenty-first.",
		);
	});

	test("M22: an international number has at least eight digits", () => {
		expect(render("+1234567").segments.some((s) => s.kind === "phone")).toBe(
			false,
		);
		expect(render("+12345678").segments.map((s) => s.kind)).toEqual(["phone"]);
	});

	test("M23: only eleven digits starting with 1 are a NANP number", () => {
		expect(say("+123456789012")).toBe(
			"plus one two three, four five six, seven eight nine, zero one two",
		);
	});

	test("M28: a token of 13 digits is left as written", () => {
		expect(say("+123 (456) 789 0123")).toBe("+123 (456) 789 0123");
		expect(noteKinds("+123 (456) 789 0123")).toEqual(["long_digit_run"]);
		expect(render("+123 (456) 789 012").segments.map((s) => s.kind)).toEqual([
			"phone",
		]);
	});

	test("M29: a token cut off at the window's end is not trusted", () => {
		const part = "a".repeat(40);
		const address = `www.example.com/${[part, part, part, part].join("/")}`;
		const result = render(`See ${address} today`);
		expect(result.segments.some((s) => s.kind === "url")).toBe(false);
		// An address longer than the window: a match stopped at the window's edge would say
		// a shorter, different address ("...@bbb.ccccccccc") and the rest as words.
		const long = `${"a".repeat(64)}@${"b".repeat(53)}.${"c".repeat(10)}.com today`;
		const cut = render(long);
		for (const segment of cut.segments.filter(
			(s) => s.kind === "email" || s.kind === "url",
		))
			expect(long.slice(segment.sourceStart, segment.sourceEnd)).toMatch(
				/\.com$/,
			);
	});

	test("M30: a token never runs into a protected run", () => {
		expect(say("EUR 4111 1111 1111 1111")).toBe("EUR 4111 1111 1111 1111");
		expect(say("EUR 4111 1111 1111 1111 ok 5")).toBe(
			"EUR 4111 1111 1111 1111 ok five",
		);
	});

	test("M43: a fraction must be proper", () => {
		expect(say("2/2 inch")).toBe("2/2 inch");
	});

	test("M45: '$200 -$300' is an amount and a negative amount", () => {
		expect(say("$200 -$300")).toBe(
			"two hundred dollars minus three hundred dollars",
		);
	});

	test("M47: a symbol glued to letters is not the configured symbol", () => {
		expect(say("ABCD$5.00")).toBe("ABCD$5.00");
	});

	test("M49: a currency name object holds only one and other", () => {
		expect(() =>
			resolveSpeechOptions({
				currencies: {
					USD: {
						major: { one: "dollar", other: "dollars", few: "dollars" },
					} as never,
				},
			}),
		).toThrow();
	});

	test("M50: a pause token never holds a letter", () => {
		expect(() =>
			resolveSpeechOptions({ pauseTokens: { short: "ab" } }),
		).toThrow();
		expect(() =>
			resolveSpeechOptions({ pauseTokens: { long: "x" } }),
		).toThrow();
	});

	test("M52: a year is spoken only from 1000 to 2999", () => {
		expect(say("3000-01-01")).toBe("3000-01-01");
		expect(noteKinds("3000-01-01")).toEqual(["invalid_value"]);
	});
});
