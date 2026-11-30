import { describe, expect, test } from "vitest";
import {
	detectCrossTurnCard,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";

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

describe("redactCardNumbers: R-15 extended forms", () => {
	test.each([
		["separator word and", "4242 and 4242 and 4242 and 4242"],
		["separator word dash", "4242 dash 4242 dash 4242 dash 4242"],
		["separator word hyphen", "4242 hyphen 4242 hyphen 4242 hyphen 4242"],
		["slash", "4111/1111/1111/1111"],
		["separator word slash", "4111 slash 1111 slash 1111 slash 1111"],
		["separator word dot", "4242 dot 4242 dot 4242 dot 4242"],
		["separator word then", "4242 then 4242 then 4242 then 4242"],
		["separator word space", "4242 space 4242 space 4242 space 4242"],
		["separator word comma", "4242 comma 4242 comma 4242 comma 4242"],
		["mixed digits and words", "4111 one one one one 1111 1111"],
		[
			"double and triple",
			"four one double one one one one one triple one one one one one one",
		],
		[
			"oh as zero",
			"six oh one one one one one one one one one one one one one seven",
		],
		["full-width digits", "４２４２ ４２４２ ４２４２ ４２４２"],
		["Arabic-Indic digits", "٤٢٤٢٤٢٤٢٤٢٤٢٤٢٤٢"],
		["zero-width characters inside", "4242\u200b4242\u200b4242\u200b4242"],
		["en dashes", "4242–4242–4242–4242"],
	])("%s", (_label, text) => {
		const r = redactCardNumbers(`card ${text} ok`);
		expect(r.text).toBe(`card ${MARK} ok`);
		expect(r.redactions).toBe(1);
	});
	test("plain text comes back unchanged (normalisation is identity on ASCII)", () => {
		const text = "Hi, I'm Pat — call 416-555-0101 about the deck.";
		expect(redactCardNumbers(text).text).toBe(text.replace("—", "-"));
	});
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
		// RD-2 Build 1 ruling 4: 555 123 4567 is not a complete phone (exchange
		// starts with 1), so it joined the card's mark; a complete phone is used.
		const r = redactCardNumbers("call 416 555 0104 4242 4242 4242 4242");
		expect(r.text).toContain(MARK);
		expect(r.text).not.toContain("4242");
		expect(r.text).toContain("416 555 0104");
	});
	test("digits split by ordinary words: each group of 4 is joined (chk-2) and masked", () => {
		// RD-2 Build 1 ruling 4: moved here from "leaves alone".
		const r = redactCardNumbers("4242 apples 4242 pears 4242 plums 4242");
		expect(r.text).toBe(`${MARK} apples ${MARK} pears ${MARK} plums ${MARK}`);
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
		// RD-2 Build 1 ruling 4: windows start at any digit (chk-1); this input holds none.
		["a Luhn-invalid 16-digit run", "4242 4242 4242 0110"],
		["a Luhn-invalid 13-digit number", "1234567890123"],
		["a short digit run", "4242 4242"],
		["a street address", "1600 Pennsylvania Avenue"],
		["a date and time", "on 2026-11-12 at 10:30"],
		["a price", "the total is $1,249.50"],
		// RD-2 Build 1 ruling 4: rule E masks a glued group of 20+ digits whole; spaced is kept.
		["a 20-digit run with no valid window", "1234 5678 9012 3450 1110"],
		// R-15 extended (2026-11-12 supersession): "4242 and 4242 and 4242 and 4242" moved to
		// the redacted cases below. A non-separator word still breaks a run:
		[
			// RD-2 Build 1 ruling 4: the joined run holds no window (chk-2).
			"digits split by ordinary words",
			"4242 apples 4242 pears 4242 plums 0110",
		],
		// RD-2 Build 1 ruling 4: no window starting at any digit (chk-1).
		["a 16-digit non-Luhn number", "4242424242420110"],
		["a phone number spoken with dash", "call me at 416 dash 555 dash 0101"],
		[
			"a phone number and an order number joined by and",
			"416 555 0101 and order 1234567",
		],
	])("%s", (_label, text) => {
		const r = redactCardNumbers(text);
		expect(r.text).toBe(text);
		expect(r.redactions).toBe(0);
	});
	test("empty text", () => {
		expect(redactCardNumbers("")).toEqual({ text: "", redactions: 0 });
	});
});

describe("detectCrossTurnCard (R-15 extended: split across two caller turns)", () => {
	test("8 + 8 digits across turns: both turns redacted", () => {
		const r = detectCrossTurnCard("my card is 4242 4242", "4242 4242 thanks");
		expect(r).toEqual({
			previous: `my card is ${MARK}`,
			current: `${MARK} thanks`,
			redactions: 1,
		});
	});
	test("words and a separator word at the joint", () => {
		const r = detectCrossTurnCard(
			"it's four two four two four two four two dash",
			"and then 4242 4242",
		);
		expect(r.redactions).toBe(1);
		expect(r.previous).not.toMatch(/four two/);
		expect(r.current).not.toMatch(/4242/);
	});
	test("only the joined window is removed from the earlier turn", () => {
		const r = detectCrossTurnCard(
			"call 416 555 0101. card 4242 4242 4242",
			"4242",
		);
		expect(r.previous).toBe(`call 416 555 0101. card ${MARK}`);
		expect(r.current).toBe(MARK);
	});
	test("the earlier digits are not at the end of the turn: the item join still continues them", () => {
		// RD-2 Build 1 ruling 4: moved here from "unchanged" (item join).
		const r = detectCrossTurnCard("4242 4242 is my code, ok", "4242 4242");
		expect(r.previous).toBe(`${MARK} is my code, ok`);
		expect(r.current).toBe(MARK);
	});
	test.each([
		["no digits", "hello", "there"],
		["a phone number split in two", "my number is 416 555", "0101"],
		// RD-2 Build 1 ruling 4: no window starting at any digit (chk-1).
		["non-Luhn 16 digits", "4242 4242", "4242 0110"],
		[
			"the later digits are not at the start",
			"4242 4242",
			"my order is 4242 4242",
		],
	])("unchanged: %s", (_label, previous, current) => {
		expect(detectCrossTurnCard(previous, current)).toEqual({
			previous,
			current,
			redactions: 0,
		});
	});
});
