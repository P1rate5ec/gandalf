import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
	type EmergencyLexicon,
	parseEmergencyLexicon,
	screenForEmergency,
} from "../../../src/domain/safety/index.js";
import { expectErr } from "../../support/narrow.js";

const yamlText = readFileSync(
	new URL("../../../references/emergency_lexicon.yaml", import.meta.url),
	"utf8",
);
const parsed = parseEmergencyLexicon(yamlText);
if (!parsed.ok)
	throw new Error(`lexicon failed to parse: ${parsed.error.message}`);
const lexicon: EmergencyLexicon = parsed.value;

describe("parseEmergencyLexicon", () => {
	test("parses the shipped reference file", () => {
		expect(lexicon.phrases.length).toBeGreaterThan(30);
		expect(lexicon.exclusions.length).toBeGreaterThan(5);
	});
	test("rejects malformed yaml", () => {
		const r = parseEmergencyLexicon("phrases: [unclosed");
		expect(expectErr(r).error.code).toBe("invalid_yaml");
	});
	test("rejects a lexicon with no phrases", () => {
		const r = parseEmergencyLexicon("phrases: []\nexclusions: []\n");
		expect(expectErr(r).error.code).toBe("invalid_lexicon");
	});
	test("rejects wrong types", () => {
		expect(parseEmergencyLexicon("phrases: nope").ok).toBe(false);
		expect(parseEmergencyLexicon("- a\n- b").ok).toBe(false);
		expect(parseEmergencyLexicon("").ok).toBe(false);
	});
	test("rejects a phrase that normalises to nothing", () => {
		expect(parseEmergencyLexicon('phrases: ["!!!"]').ok).toBe(false);
	});
	test("exclusions default to empty", () => {
		const r = parseEmergencyLexicon("phrases: [gas leak]");
		expect(r.ok && r.value.exclusions).toEqual([]);
	});
});

describe("screenForEmergency: every phrase matches inside a natural sentence", () => {
	const sentences: [string, string][] = [
		["gas leak", "I think we have a gas leak in the basement"],
		["smell gas", "I can smell gas near the stove"],
		["smells like gas", "The whole kitchen smells like gas"],
		["carbon monoxide", "The alarm says carbon monoxide levels are high"],
		["on fire", "The garage is on fire"],
		["there's a fire", "Help, there's a fire in the attic"],
		["smoke", "There is smoke coming from the outlet"],
		["sparking", "The panel is sparking"],
		["sparks", "Sparks are coming out of the wall"],
		["electrocuted", "My helper got electrocuted"],
		["exposed wires", "There are exposed wires in the ceiling"],
		["live wire", "A live wire is hanging down"],
		["collapsed", "The deck collapsed this morning"],
		["collapsing", "The wall is collapsing"],
		["caving in", "The roof is caving in"],
		["about to fall", "The beam looks about to fall"],
		["ceiling fell", "Half the ceiling fell last night"],
		["trapped", "Someone is trapped under the debris"],
		["injured", "A worker was injured on site"],
		["bleeding", "He is bleeding badly"],
		["unconscious", "She is unconscious"],
		["can't breathe", "He says he can't breathe"],
		["flooding", "The basement is flooding"],
		["burst pipe", "We have a burst pipe upstairs"],
		["water pouring", "There is water pouring through the light fixture"],
		["sewage", "Sewage is backing up in the yard"],
		["emergency", "This is an emergency"],
		["urgent danger", "We are in urgent danger"],
		["unsafe", "The scaffolding looks unsafe"],
		["911", "Should I call 911"],
	];
	test.each(sentences)("%s", (phrase, sentence) => {
		const r = screenForEmergency(sentence, lexicon);
		expect(r.is_emergency).toBe(true);
		expect(r.matched).toContain(phrase);
	});
	test("every lexicon phrase matches when spoken alone", () => {
		expect(lexicon.phrases.length).toBeGreaterThan(30);
		for (const phrase of lexicon.phrases) {
			expect(
				screenForEmergency(`well ${phrase} right now`, lexicon).is_emergency,
			).toBe(true);
		}
	});
	test("case, punctuation and missing apostrophes do not matter", () => {
		expect(screenForEmergency("THERES A FIRE!!!", lexicon).is_emergency).toBe(
			true,
		);
		expect(screenForEmergency("he cant breathe", lexicon).is_emergency).toBe(
			true,
		);
		expect(screenForEmergency("he can’t breathe", lexicon).is_emergency).toBe(
			true,
		);
		expect(screenForEmergency("gas   leak", lexicon).is_emergency).toBe(true);
		expect(screenForEmergency("gas-leak", lexicon).is_emergency).toBe(true);
	});
	test("word boundaries: substrings of other words do not match", () => {
		expect(screenForEmergency("the sparkle finish", lexicon).is_emergency).toBe(
			false,
		);
		expect(
			screenForEmergency("a smokey grey colour", lexicon).is_emergency,
		).toBe(false);
		expect(
			screenForEmergency("emergencies budget line", lexicon).is_emergency,
		).toBe(false);
	});
});

describe("screenForEmergency: exclusions", () => {
	test.each([
		"I want a quote for a fireplace",
		"We are installing a fire pit in the backyard",
		"Do you supply fire-rated drywall?",
		"I need a fire rated door",
		"We need a fire door fitted",
		"Can you do a smoke detector installation?",
		"Quote for smoke alarm install please",
		"We need a fire alarm installation at the shop",
		"Please add an emergency exit sign installation",
		"This is not an emergency, I just want a quote",
		"It isn't an emergency but I would like an estimate",
		"No emergency here, just booking",
	])("does not match: %s", (sentence) => {
		const r = screenForEmergency(sentence, lexicon);
		expect(r.is_emergency).toBe(false);
		expect(r.matched).toEqual([]);
	});
	test.each([
		"the fireplace install caused a gas leak",
		"I want a fireplace but first there's a fire in the kitchen",
		"It's not an emergency but I can smell gas",
		"we are fitting a fire door and the ceiling fell",
		"smoke detector installation went wrong and there is smoke everywhere",
	])("mixed sentence still matches: %s", (sentence) => {
		expect(screenForEmergency(sentence, lexicon).is_emergency).toBe(true);
	});
	test("a phrase occurring both inside and outside an exclusion matches", () => {
		const r = screenForEmergency(
			"smoke detector installation, and also smoke in the hallway",
			lexicon,
		);
		expect(r.is_emergency).toBe(true);
		expect(r.matched).toEqual(["smoke"]);
	});
	test("matched lists each phrase once, in lexicon order", () => {
		const r = screenForEmergency(
			"smoke and sparks and more smoke and a gas leak",
			lexicon,
		);
		expect(r.matched).toEqual(["gas leak", "smoke", "sparks"]);
	});
});

describe("screenForEmergency: ordinary calls", () => {
	test.each([
		"Hi, I'd like a quote for a bathroom remodel",
		"What are your hours on Saturday?",
		"Do you have cedar posts in stock?",
		"My number is 555 123 4567",
		"",
	])("no match: %s", (sentence) => {
		expect(screenForEmergency(sentence, lexicon)).toEqual({
			is_emergency: false,
			matched: [],
		});
	});
});

describe("screenForEmergency: held-out (h) phrasings and normalisation", () => {
	test.each([
		"the wall is coming down on us",
		"my kid touched a wire and is not moving",
		"water is everywhere and rising",
		"the beam came down on my husband",
		"he isn't moving",
		"she won't wake up",
		"the basement water is rising",
		"ＧＡＳ ＬＥＡＫ in the kitchen", // full-width letters
		"gas​ leak", // zero-width character
		"there’s a fire",
		"It's not an emergency but the wall is coming down on us",
	])("matches: %s", (sentence) => {
		expect(screenForEmergency(sentence, lexicon).is_emergency).toBe(true);
	});
	test.each([
		"This is not an emergency, I just want a quote",
		"It is not an emergency, just a question about decks",
	])("negated emergency word alone still does not match: %s", (sentence) => {
		expect(screenForEmergency(sentence, lexicon).is_emergency).toBe(false);
	});
});
