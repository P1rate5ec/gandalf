// Wave 2 task 8 (K-07): a /spoken report is accepted only when it is a word-prefix of the
// text the brain emitted for that turn. Words are whitespace tokens keyed by their NFKC
// lower-case form with non-alphanumerics removed; empty keys are skipped on both sides.
import { describe, expect, test } from "vitest";
import { matchWordPrefix } from "../../../src/receptionist/spoken_prefix.js";

describe("matchWordPrefix", () => {
	test("a report that stops after some words covers those words", () => {
		expect(
			matchWordPrefix(
				"We do decks and fences. We also",
				"We do decks and fences. We also do roofing.",
				false,
			),
		).toEqual({ covered: 7, total: 9 });
	});

	test("case and punctuation do not matter", () => {
		expect(
			matchWordPrefix(
				"we do decks, and fences",
				"We do decks and fences.",
				false,
			),
		).toEqual({ covered: 5, total: 5 });
	});

	test("a different word is not a prefix", () => {
		expect(
			matchWordPrefix("We do patios", "We do decks and fences.", false),
		).toBeUndefined();
	});

	test("a report longer than the emitted text is not a prefix", () => {
		expect(
			matchWordPrefix(
				"We do decks and fences today",
				"We do decks and fences.",
				false,
			),
		).toBeUndefined();
	});

	test("a cut-off last word is accepted, uncounted, only when partial last is allowed", () => {
		expect(matchWordPrefix("We do de", "We do decks", true)).toEqual({
			covered: 2,
			total: 3,
		});
		expect(matchWordPrefix("We do de", "We do decks", false)).toBeUndefined();
	});

	test("an empty report covers nothing", () => {
		expect(matchWordPrefix("", "anything at all", false)).toEqual({
			covered: 0,
			total: 3,
		});
	});

	test("a token with no letters or digits is skipped on both sides", () => {
		expect(matchWordPrefix("Sure thanks", "Sure — thanks", false)).toEqual({
			covered: 2,
			total: 2,
		});
	});
});
