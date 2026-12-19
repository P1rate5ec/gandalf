// Lane leadintake (D-188): the deterministic spam screen. An emergency always wins.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseEmergencyLexicon } from "../../../src/domain/safety/index.js";
import {
	SPAM_PHRASES,
	type SpamScreenInput,
	screenForSpam,
	spamPhrasesIn,
} from "../../../src/domain/spam/index.js";

const parsed = parseEmergencyLexicon(
	readFileSync(
		new URL("../../../references/emergency_lexicon.yaml", import.meta.url),
		"utf8",
	),
);
if (!parsed.ok) throw new Error("the emergency lexicon did not parse");
const lexicon = parsed.value;

const input = (over: Partial<SpamScreenInput> = {}): SpamScreenInput => ({
	caller_texts: ["Hello?"],
	lexicon,
	urgent: false,
	emergency_delivered: false,
	blocked: false,
	left_nothing: true,
	asked_for_human: false,
	earlier_empty_calls: 0,
	repeat_calls: 3,
	...over,
});

describe("what is spam", () => {
	test("an ordinary short call is not", () => {
		expect(screenForSpam(input())).toBeUndefined();
	});

	test("a blocked number is, when the call left nothing, whatever was said", () => {
		expect(
			screenForSpam(
				input({
					blocked: true,
					caller_texts: ["I", "need", "a", "new", "roof", "please"],
				}),
			),
		).toBe("blocked_number");
	});

	// FL-413: a lead left by a blocked number is never hidden from the owner's lists.
	test("a blocked number whose call left a lead, a task or a request is not", () => {
		expect(
			screenForSpam(input({ blocked: true, left_nothing: false })),
		).toBeUndefined();
	});

	test("a robocall script in a short call that left nothing is", () => {
		expect(
			screenForSpam(
				input({
					caller_texts: [
						"We have been trying to reach you about your car's Extended Warranty.",
					],
				}),
			),
		).toBe("spam_phrase");
	});

	test("the owner's own phrases count too", () => {
		const said = ["I am calling from Acme duct cleaning with a special offer"];
		expect(screenForSpam(input({ caller_texts: said }))).toBeUndefined();
		expect(
			screenForSpam(
				input({ caller_texts: said, extra_phrases: ["Acme duct cleaning"] }),
			),
		).toBe("spam_phrase");
	});

	test("the same words are not spam once something was recorded, a person was asked for, or the caller talked on", () => {
		const caller_texts = [
			"Is this about a business loan? I need a deck built.",
		];
		expect(
			screenForSpam(input({ caller_texts, left_nothing: false })),
		).toBeUndefined();
		expect(
			screenForSpam(input({ caller_texts, asked_for_human: true })),
		).toBeUndefined();
		expect(
			screenForSpam(
				input({ caller_texts: [...caller_texts, "a", "b", "c", "d"] }),
			),
		).toBeUndefined();
	});

	test("repeated empty calls from one number are, at the configured count and not before", () => {
		expect(
			screenForSpam(input({ earlier_empty_calls: 2, repeat_calls: 3 })),
		).toBeUndefined();
		expect(
			screenForSpam(input({ earlier_empty_calls: 3, repeat_calls: 3 })),
		).toBe("repeat_caller");
		expect(
			screenForSpam(
				input({ earlier_empty_calls: 9, repeat_calls: 3, left_nothing: false }),
			),
		).toBeUndefined();
	});
});

describe("an emergency always wins", () => {
	test.each([
		["urgent", { urgent: true }],
		["the emergency script was said", { emergency_delivered: true }],
		[
			"the caller's words match the lexicon",
			{ caller_texts: ["Press one to hear more", "wait, I smell gas"] },
		],
	] as const)(
		"%s: never spam, even from a blocked number with a script and many empty calls",
		(_name, over) => {
			expect(
				screenForSpam(
					input({
						blocked: true,
						earlier_empty_calls: 50,
						caller_texts: [
							"this is a recorded message about your final notice",
						],
						...over,
					}),
				),
			).toBeUndefined();
		},
	);

	test("no built-in spam phrase is itself an emergency phrase, and each is found as whole words", () => {
		for (const phrase of SPAM_PHRASES) {
			expect(spamPhrasesIn(`well ${phrase.toUpperCase()}, okay`)).toContain(
				phrase,
			);
			expect(screenForSpam(input({ caller_texts: [phrase] })), phrase).toBe(
				"spam_phrase",
			);
		}
		expect(spamPhrasesIn("we do business loans")).toEqual([]);
	});
});
