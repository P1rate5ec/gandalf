// What a transport reports as spoken: the emitted text of a turn (its say lines joined by one
// space) and a word-prefix of it for a barge-in. The brain's own matcher is the judge of whether
// a prefix is acceptable, so every prefix made here is checked against it.
import { describe, expect, test } from "vitest";
import { matchWordPrefix } from "../../../src/receptionist/spoken_prefix.js";
import {
	emittedText,
	wordPrefix,
} from "../../../src/voice_loop/word_prefix.js";

describe("emittedText", () => {
	test("say lines joined by one space", () => {
		expect(emittedText(["We do decks.", "We also do roofing."])).toBe(
			"We do decks. We also do roofing.",
		);
	});
	test("no say lines is the empty text", () => {
		expect(emittedText([])).toBe("");
	});
});

describe("wordPrefix", () => {
	const TEXT = "We do decks and fences. We also do roofing.";

	test("the first words, punctuation kept as emitted", () => {
		expect(wordPrefix(TEXT, 5)).toEqual({
			text: "We do decks and fences.",
			heard: 5,
			total: 9,
		});
	});
	test("zero words is the empty text", () => {
		expect(wordPrefix(TEXT, 0)).toEqual({ text: "", heard: 0, total: 9 });
	});
	test("more words than the turn has is the whole turn", () => {
		expect(wordPrefix(TEXT, 99)).toEqual({ text: TEXT, heard: 9, total: 9 });
	});
	test("runs of whitespace and line breaks count as one separator", () => {
		expect(wordPrefix("  One   two\n three ", 2)).toEqual({
			text: "One two",
			heard: 2,
			total: 3,
		});
	});
	test("a negative or fractional count is refused", () => {
		expect(() => wordPrefix(TEXT, -1)).toThrow(RangeError);
		expect(() => wordPrefix(TEXT, 1.5)).toThrow(RangeError);
	});
	test("every prefix is one the brain's matcher accepts, covering no more words than asked", () => {
		const emitted =
			"Your phone number is 4 1 6, 5 5 5 — 0 1 2 3. Is that right?";
		const total = wordPrefix(emitted, 0).total;
		for (let n = 0; n <= total; n++) {
			const prefix = wordPrefix(emitted, n);
			const match = matchWordPrefix(prefix.text, emitted, true);
			expect(match, `prefix of ${n}`).toBeDefined();
			expect(match?.covered).toBeLessThanOrEqual(n);
		}
		expect(
			matchWordPrefix(wordPrefix(emitted, total).text, emitted, false),
		).toEqual(matchWordPrefix(emitted, emitted, false));
	});
});
