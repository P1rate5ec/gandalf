import { describe, expect, test } from "vitest";
import {
	quotedFrom,
	statesAmount,
	statesPercent,
	statesTaxClass,
} from "../../../src/domain/office/owner_words.js";

describe("the excerpt is the owner's own, word for word", () => {
	const said = [
		"Deck for Pat:  twelve hundred for labour, 85 an hour after that",
	];
	test.each([
		"twelve hundred for labour",
		"Twelve Hundred  for labour",
		"85 an hour",
	])("%s", (words) => expect(quotedFrom(words, said)).toBe(true));
	test.each([
		"",
		"  ",
		"thirteen hundred for labour",
		"5 an hour",
		"Deck for P",
	])("not: %j", (words) => expect(quotedFrom(words, said)).toBe(false));
	test("with nothing said, nothing matches", () => {
		expect(quotedFrom("85", [])).toBe(false);
	});
	test("words from two messages cannot be joined", () => {
		expect(quotedFrom("labour 85", ["labour", "85"])).toBe(false);
	});
});

describe("the excerpt holds the amount", () => {
	test.each([
		["$4,200 for the deck", 420_000],
		["4200 for the deck", 420_000],
		["4,200.50 all in", 420_050],
		["four thousand two hundred", 420_000],
		["4.2k", 420_000],
		["eighty-five dollars an hour", 8500],
		["85 dollars an hour", 8500],
		["charge CAD 85", 8500],
		["50 cents each", 50],
	])("%s is %d", (words, minor) => {
		expect(statesAmount(words, minor, "CAD")).toBe(true);
	});
	test.each([
		["4200 for the deck", 42_000],
		["about the deck", 420_000],
		["a few hundred dollars", 30_000],
		["$4,200 for 20 feet", 2000],
		["USD 85 an hour", 8500],
		["85 euros", 8500],
	])("%s is not %d", (words, minor) => {
		expect(statesAmount(words, minor, "CAD")).toBe(false);
	});
});

describe("the excerpt holds the markup", () => {
	test.each([
		["mark it up 15%", 1500],
		["fifteen percent on materials", 1500],
		["7.5 percent", 750],
	])("%s", (words, bps) => expect(statesPercent(words, bps)).toBe(true));
	test("another percentage, or none", () => {
		expect(statesPercent("15%", 1600)).toBe(false);
		expect(statesPercent("mark it up 15", 1500)).toBe(false);
	});
});

/* Review M4: the model does not choose a line's tax class. */
describe("the excerpt names the tax class", () => {
	test.each([
		"delivery is 40, tax exempt",
		"delivery is 40 and tax exempt",
		"40 for delivery, no tax on it",
		"delivery 40 and it is not taxable",
		"delivery 40, tax free",
		"40 without tax for delivery",
		"don't charge tax on delivery, 40",
		"delivery is 40 zero-rated",
	])("exempt: %s", (words) => {
		expect(statesTaxClass(words, "exempt")).toBe(true);
		expect(statesTaxClass(words, "standard")).toBe(false);
	});
	test.each([
		"delivery is 40",
		"delivery is 40 plus tax",
		"delivery 40, it is not exempt",
		"delivery 40, not tax free",
		"40 for delivery, isn't exempt",
		"40 for delivery, the exempt form is missing? no, charge tax",
	])("not exempt: %s", (words) =>
		expect(statesTaxClass(words, "exempt")).toBe(false),
	);
	test.each([
		"delivery 40 plus tax",
		"delivery is taxable",
		"40 and charge tax",
	])("standard: %s", (words) =>
		expect(statesTaxClass(words, "standard")).toBe(true),
	);
	test("no word on tax names no class", () =>
		expect(statesTaxClass("labour is 85 an hour", "standard")).toBe(false));
});
