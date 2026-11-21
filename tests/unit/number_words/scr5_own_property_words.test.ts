// Sweep C, fix round 1, SCR-5 (review, Low). The number-word classifier
// (src/domain/safety/number_words.ts, `tokenize`) looked a spoken word up in its word table with
// a plain property read, so a word that names a property every object inherits found that
// inherited value instead of nothing. Words are runs of letters, lower-cased, so the one such
// word a caller can say is "constructor". It had no visible effect (the token got no class and
// was treated as an ordinary word), but it was one change away from mattering in the guard that
// reads spoken money figures.
//
// Ruling: the table is read by own property only (`Object.hasOwn`).
//
// The plain cases below pin what a caller's words give. They pass with either read, because the
// inherited value happened to be harmless. The last test is the one that fails under an inherited
// read: for its duration it gives every object an inherited property shaped like a table entry,
// under a made-up word, and that word must still not be a number.
import { describe, expect, test } from "vitest";
import { findSpelledNumbers } from "../../../src/domain/safety/number_words.js";

const values = (text: string): number[] =>
	findSpelledNumbers(text).map((found) => found.value);

describe("SCR-5: a word that names an inherited property is an ordinary word", () => {
	test.each([
		["constructor", []],
		["two constructor three", [2, 3]],
		["a constructor hundred", [100]],
		["one hundred and constructor", [100]],
		["twenty constructor", [20]],
		["__proto__ five", [5]],
		["five hasOwnProperty toString valueOf six", [5, 6]],
	] as [string, number[]][])("%j gives the numbers %j", (text, expected) => {
		expect(values(text)).toEqual(expected);
	});

	test("the word reads exactly as a made-up word of the same length does", () => {
		for (const frame of [
			"two # three",
			"a # hundred",
			"one hundred and #",
			"# thousand five",
			"twenty-# one",
		])
			expect(
				findSpelledNumbers(frame.replace("#", "constructor")),
				frame,
			).toEqual(findSpelledNumbers(frame.replace("#", "qqqqqqqqqqq")));
	});

	test("the numbers on each side of the word keep their own places", () => {
		expect(findSpelledNumbers("two constructor three")).toEqual([
			{ value: 2, start: 0, end: 3 },
			{ value: 3, start: 16, end: 21 },
		]);
	});

	test("a word every object inherits as a table entry is still not a number", () => {
		const word = "sweepcinheritedword";
		const plain: Record<string, unknown> = {};
		Object.defineProperty(Object.prototype, word, {
			configurable: true,
			enumerable: false,
			value: { cls: "unit", value: 7 },
		});
		try {
			// Guard: a plain read does find the inherited entry while it is there.
			expect(plain[word]).toEqual({ cls: "unit", value: 7 });
			expect(values(`two ${word}`)).toEqual([2]);
			expect(values(`${word} hundred`)).toEqual([100]);
			expect(values(word)).toEqual([]);
		} finally {
			Reflect.deleteProperty(Object.prototype, word);
		}
		expect(plain[word]).toBeUndefined();
	});
});
