import { describe, expect, test } from "vitest";
import {
	heardPrefix,
	leastPlayMs,
	wordCount,
} from "../../../../src/http/carrier/heard.js";

describe("heardPrefix", () => {
	const said = "Thanks, Anna. Your visit is Tuesday at nine. Is that right?";
	test.each([
		["from the start", "Thanks, Anna. Your visit", "Thanks, Anna. Your visit"],
		["case and punctuation", "thanks anna your", "Thanks, Anna. Your"],
		[
			"a later sentence brings what came before",
			"Is that",
			"Thanks, Anna. Your visit is Tuesday at nine. Is that",
		],
		[
			"a last word cut off",
			"Your visit is Tues",
			"Thanks, Anna. Your visit is",
		],
		["all of it", said, said],
		["nothing", "", ""],
		["only punctuation", "...", ""],
		["words that were never said", "goodbye for now", ""],
		["more than was said", `${said} and more words`, ""],
	])("%s", (_name, heard, expected) => {
		expect(heardPrefix(said, heard)).toBe(expected);
	});
	test("a run found twice takes the earlier one: less was heard", () => {
		expect(heardPrefix("Yes. The deck. Yes. The roof.", "Yes. The")).toBe(
			"Yes. The",
		);
	});
	test("the prefix is always words of the text, in order", () => {
		for (const heard of ["visit is", "nine", "x", "that right?"])
			expect(said.startsWith(heardPrefix(said, heard))).toBe(true);
	});
});
test("a reply's shortest length follows its words, not its punctuation", () => {
	expect(wordCount("one, two - three")).toBe(3);
	expect(leastPlayMs("one two")).toBe(300);
});
