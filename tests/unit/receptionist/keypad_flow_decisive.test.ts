// Wave 2 task 12, fix round 1 (ruling I): the one helper that says whether a keypad entry, as
// received, is a decisive 1 or 2. Exact: trimmed of ASCII whitespace at both ends, it matches
// /^[12]#*$/ and the entry is not longer than the keypad length limit (32 characters).
import { describe, expect, test } from "vitest";
import { decisiveDigit } from "../../../src/receptionist/keypad_flow.js";

const LIMIT = 32;

describe("decisiveDigit (ruling I)", () => {
	test.each([
		["1", "1"],
		["2", "2"],
		["1#", "1"],
		["2#", "2"],
		["1##", "1"],
		[" 1", "1"],
		["1 ", "1"],
		[" 2# ", "2"],
		["\t1\n", "1"],
		[`1${"#".repeat(LIMIT - 1)}`, "1"], // exactly the limit
		[`2${"#".repeat(LIMIT - 1)}`, "2"],
	] as const)("%j is decisive %s", (entry, digit) => {
		expect(decisiveDigit(entry)).toBe(digit);
	});

	test.each([
		"",
		"#",
		"##",
		" ",
		"a1",
		"A1",
		"1a",
		"1*",
		"*1",
		"11",
		"12",
		"21",
		"#1",
		"0",
		"3",
		"１", // full-width 1
		"２",
		"1 5",
		"1 #",
		"1 ", // a non-ASCII space is not trimmed
		`1${"#".repeat(LIMIT - 2)}5`,
		`1${"#".repeat(LIMIT - 1)}5`, // 33 characters
		`2${"#".repeat(40)}`,
		`1${"#".repeat(LIMIT)}`, // over the limit, only 1 and #
	])("%j is not decisive", (entry) => {
		expect(decisiveDigit(entry)).toBeUndefined();
	});
});
