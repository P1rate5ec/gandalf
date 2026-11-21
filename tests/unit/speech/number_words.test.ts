import { describe, expect, test } from "vitest";
import { findSpelledNumbers } from "../../../src/domain/safety/index.js";
import {
	cardinalWords,
	chunkSizes,
	digitWords,
	MAX_CARDINAL,
	ordinalWords,
	yearWords,
} from "../../../src/domain/speech/number_words.js";
import { seeded } from "./support.js";

describe("number words", () => {
	test("an independent reader gets the same number back from the words", () => {
		// The spoken-claims guard's own parser (src/domain/safety/number_words.ts) reads spelled
		// numbers below one billion. It was written separately, so it is an oracle here.
		const next = seeded(7);
		const values = [0, 1, 12, 20, 21, 99, 100, 101, 110, 999, 1000, 1001, 1249];
		values.push(12_495, 100_000, 999_999, 1_000_000, 1_000_001, 999_999_999);
		for (let index = 0; index < 4000; index++)
			values.push(Math.floor(next() * 10 ** (1 + Math.floor(next() * 9))));
		for (const value of values) {
			for (const and of [false, true]) {
				const found = findSpelledNumbers(cardinalWords(value, and));
				expect(found.map((n) => n.value)).toEqual([value]);
			}
		}
	});

	test.each([
		[1_000_000_000, "one billion"],
		[1_000_000_001, "one billion one"],
		[20_000_300_004, "twenty billion three hundred thousand four"],
		[
			MAX_CARDINAL,
			`${"nine hundred ninety-nine billion nine hundred ninety-nine million "}nine hundred ninety-nine thousand nine hundred ninety-nine`,
		],
	])("billions: %i", (value, spoken) => {
		expect(cardinalWords(value)).toBe(spoken);
	});

	test.each([
		[-1],
		[1.5],
		[MAX_CARDINAL + 1],
		[Number.NaN],
		[Number.POSITIVE_INFINITY],
	])(
		"a value outside the table is returned as digits, never as wrong words: %s",
		(value) => {
			expect(cardinalWords(value)).toBe(String(value));
		},
	);

	test("every ordinal from 1 to 1000 ends as an ordinal of its cardinal", () => {
		for (let value = 1; value <= 1000; value++) {
			const ordinal = ordinalWords(value);
			expect(ordinal).toMatch(/(?:first|second|third|th)$/);
			expect(ordinal.split(/[ -]/).length).toBe(
				cardinalWords(value).split(/[ -]/).length,
			);
		}
		expect(ordinalWords(40)).toBe("fortieth");
		expect(ordinalWords(1000)).toBe("one thousandth");
	});

	test.each([
		[1000, "one thousand"],
		[1066, "ten sixty-six"],
		[1800, "eighteen hundred"],
		[1905, "nineteen oh five"],
		[1999, "nineteen ninety-nine"],
		[2000, "two thousand"],
		[2009, "two thousand nine"],
		[2010, "twenty ten"],
		[2026, "twenty twenty-six"],
		[2100, "twenty-one hundred"],
	])("year %i", (year, spoken) => {
		expect(yearWords(year)).toBe(spoken);
	});

	test("digit strings and their groups", () => {
		expect(digitWords("0142")).toBe("zero one four two");
		expect(
			digitWords("0142", { zeroWord: "oh", repeatedDigits: "plain" }),
		).toBe("oh one four two");
		expect(
			digitWords("5550001", {
				zeroWord: "zero",
				repeatedDigits: "double_triple",
			}),
		).toBe("triple five triple zero one");
		for (let length = 1; length <= 12; length++) {
			const sizes = chunkSizes(length);
			expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(length);
			if (length > 1) expect(sizes.every((size) => size >= 2)).toBe(true);
		}
		expect(chunkSizes(7)).toEqual([3, 4]);
		expect(chunkSizes(10)).toEqual([3, 3, 4]);
	});
});
