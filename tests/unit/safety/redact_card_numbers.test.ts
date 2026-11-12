import { describe, expect, test } from "vitest";
import { redactCardNumbers } from "../../../src/domain/safety/index.js";

const MARK = "[card number removed]";

/** Luhn-valid published test numbers (not real accounts). */
const VALID = [
	"4242424242424242", // Visa 16
	"4111111111111111", // Visa 16
	"5555555555554444", // Mastercard
	"378282246310005", // Amex 15
	"6011111111111117", // Discover
	"3530111333300000", // JCB
	"4012888888881881", // Visa
	"4222222222222", // Visa 13
	"6200000000000005", // 16
	"6759649826438453", // Maestro 16
	"6799990100000000019", // 19 digits
];

function luhn(digits: string): boolean {
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let d = Number(digits[i]);
		if (double) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
		double = !double;
	}
	return sum % 10 === 0;
}

describe("fixtures are Luhn-valid", () => {
	test.each(VALID)("%s", (n) => expect(luhn(n)).toBe(true));
});

describe("redactCardNumbers: redacts", () => {
	test.each(VALID)("contiguous %s", (n) => {
		const r = redactCardNumbers(`my card is ${n} thanks`);
		expect(r.text).toBe(`my card is ${MARK} thanks`);
		expect(r.redactions).toBe(1);
	});
	test("groups of four with spaces", () => {
		expect(redactCardNumbers("4242 4242 4242 4242").text).toBe(MARK);
	});
	test("dashes", () => {
		expect(redactCardNumbers("4242-4242-4242-4242").text).toBe(MARK);
	});
	test("dots", () => {
		expect(redactCardNumbers("4242.4242.4242.4242").text).toBe(MARK);
	});
	test("single digits separated by spaces", () => {
		const r = redactCardNumbers("it is 4 2 4 2 4 2 4 2 4 2 4 2 4 2 4 2 ok");
		expect(r.text).toBe(`it is ${MARK} ok`);
	});
	test("amex 4-6-5 grouping", () => {
		expect(redactCardNumbers("3782 822463 10005").text).toBe(MARK);
	});
	test("sentence punctuation after the card is preserved", () => {
		expect(redactCardNumbers("Card 4242 4242 4242 4242.").text).toBe(
			`Card ${MARK}.`,
		);
	});
	test("comma separated groups", () => {
		expect(redactCardNumbers("4242, 4242, 4242, 4242").text).toBe(MARK);
	});
	test("spoken digit words", () => {
		const r = redactCardNumbers(
			"four two four two four two four two four two four two four two four two",
		);
		expect(r.text).toBe(MARK);
	});
	test("mixed digits and digit words", () => {
		expect(redactCardNumbers("4242 4242 four two four two 4242").text).toBe(
			MARK,
		);
	});
	test("two cards in one utterance", () => {
		const r = redactCardNumbers(
			"4242424242424242 and also 5555 5555 5555 4444",
		);
		expect(r.text).toBe(`${MARK} and also ${MARK}`);
		expect(r.redactions).toBe(2);
	});
	test("a card glued to a preceding phone number is still found", () => {
		const r = redactCardNumbers("call 555 123 4567 4242 4242 4242 4242");
		expect(r.text).toContain(MARK);
		expect(r.text).not.toContain("4242");
		expect(r.text).toContain("555 123");
	});
	test("original digits never survive", () => {
		const r = redactCardNumbers("pay with 4111 1111 1111 1111 please");
		expect(r.text).not.toMatch(/1111/);
	});
});

describe("redactCardNumbers: security code", () => {
	test("redacts a cvv that follows a redacted card", () => {
		const r = redactCardNumbers("4242 4242 4242 4242 cvv 123");
		expect(r.text).toBe(`${MARK} cvv [security code removed]`);
		expect(r.redactions).toBe(2);
	});
	test("security code wording", () => {
		const r = redactCardNumbers(
			"4242424242424242 and the security code is 4567",
		);
		expect(r.text).not.toMatch(/4567/);
	});
	test("cvc with 3 digits after the card, expiry untouched", () => {
		const r = redactCardNumbers("4242424242424242 exp 12/27 cvc 999");
		expect(r.text).toContain("12/27");
		expect(r.text).not.toContain("999");
	});
	test("digits before the label", () => {
		const r = redactCardNumbers("4242424242424242 and 321 is the cvv");
		expect(r.text).not.toContain("321");
	});
	test("a 3-digit number without a cvv label is kept", () => {
		const r = redactCardNumbers("4242424242424242 and I want 300 bags");
		expect(r.text).toContain("300 bags");
	});
	test("cvv without a card in the text is left alone (documented gap)", () => {
		expect(redactCardNumbers("cvv 123").text).toBe("cvv 123");
	});
});

describe("redactCardNumbers: leaves alone", () => {
	test.each([
		["a US phone number", "call me on 555-123-4567"],
		["an 11-digit phone number", "my number is 1 555 123 4567"],
		["a 10-digit phone with dots", "555.123.4567"],
		["an order number", "order 100234 is ready"],
		["a Luhn-invalid 16-digit run", "4242 4242 4242 4241"],
		["a Luhn-invalid 13-digit number", "1234567890123"],
		["a short digit run", "4242 4242"],
		["a street address", "1600 Pennsylvania Avenue"],
		["a date and time", "on 2026-11-12 at 10:30"],
		["a price", "the total is $1,249.50"],
		["a 20-digit run with no valid window", "12345678901234567890"],
		["digits split by words", "4242 and 4242 and 4242 and 4242"],
	])("%s", (_label, text) => {
		const r = redactCardNumbers(text);
		expect(r.text).toBe(text);
		expect(r.redactions).toBe(0);
	});
	test("empty text", () => {
		expect(redactCardNumbers("")).toEqual({ text: "", redactions: 0 });
	});
});
