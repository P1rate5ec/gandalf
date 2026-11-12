import { describe, expect, test } from "vitest";
import { findSpelledNumbers } from "../../../src/domain/safety/index.js";

function values(text: string): number[] {
	return findSpelledNumbers(text).map((n) => n.value);
}

describe("findSpelledNumbers", () => {
	test.each([
		["zero", 0],
		["one", 1],
		["twelve", 12],
		["nineteen", 19],
		["twenty", 20],
		["twenty five", 25],
		["twenty-five", 25],
		["ninety nine", 99],
		["one hundred", 100],
		["a hundred", 100],
		["hundred", 100],
		["one hundred and five", 105],
		["one hundred twenty five", 125],
		["two hundred", 200],
		["twelve hundred", 1200],
		["fifteen hundred", 1500],
		["twenty five hundred", 2500],
		["one thousand", 1000],
		["a thousand", 1000],
		["one thousand two hundred fifty", 1250],
		["one thousand two hundred and fifty", 1250],
		["one thousand and five", 1005],
		["two thousand", 2000],
		["ten thousand", 10_000],
		["ninety nine thousand nine hundred ninety nine", 99_999],
		["two hundred thousand", 200_000],
		["two hundred fifty thousand", 250_000],
		["one million", 1_000_000],
		["a million", 1_000_000],
		["one million two hundred thousand", 1_200_000],
		[
			"nine hundred ninety nine million nine hundred ninety nine thousand nine hundred ninety nine",
			999_999_999,
		],
		["Twelve Hundred", 1200],
		["TWENTY-FIVE", 25],
	])("%s = %i", (text, expected) => {
		expect(values(text)).toEqual([expected]);
	});

	test("reports positions of the whole run", () => {
		const text = "that is twenty five hundred dollars total";
		const [n] = findSpelledNumbers(text);
		expect(n && text.slice(n.start, n.end)).toBe("twenty five hundred");
	});

	test("a non-grammatical run splits into separate numbers", () => {
		expect(values("two fifty")).toEqual([2, 50]);
		expect(values("fifty sixty")).toEqual([50, 60]);
		expect(values("five five five")).toEqual([5, 5, 5]);
	});

	test("numbers separated by other words are separate", () => {
		expect(values("three bags and four boxes")).toEqual([3, 4]);
	});

	test("and is not part of a number unless it joins number words", () => {
		expect(values("one hundred and then a cat")).toEqual([100]);
		expect(values("fifty and cents")).toEqual([50]);
	});

	test("the word a joins only before a scale word", () => {
		expect(values("a dog and a hundred")).toEqual([100]);
		expect(values("a bag")).toEqual([]);
	});

	test("text without number words", () => {
		expect(values("the quick brown fox")).toEqual([]);
		expect(values("")).toEqual([]);
	});

	test("words that only contain number words are not numbers", () => {
		expect(values("someone phoned tonight, onerous honest nineteenth")).toEqual(
			[],
		);
	});
});
