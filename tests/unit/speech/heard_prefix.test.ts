import { describe, expect, test } from "vitest";
import {
	type SpeechRendering,
	sourcePrefixForHeardText,
	sourcePrefixForLength,
	sourcePrefixForSegments,
	sourcePrefixForWords,
	spokenWords,
	toSsml,
} from "../../../src/domain/speech/index.js";
import { matchWordPrefix } from "../../../src/receptionist/spoken_prefix.js";
import { render, seeded } from "./support.js";

/**
 * SPR-5 and SPR-6: what a transport can report (segments reached by marks, words from word
 * timings, the heard text) gives back the written prefix the brain's /spoken accepts. A segment
 * is heard when its last letter or digit is: an absorbed full stop never drops it.
 */

const TOKENS = [
	"$1,249.50",
	"-$5.00",
	"1,249.50 EUR",
	"$0.50",
	"8.25%",
	"12,345",
	"3rd",
	"12 ft",
	"2x4",
	"3/4 inch",
	"10'6\"",
	"10:30 AM",
	"10:30 a.m.",
	"at 9:30",
	"14:00",
	"November 17th, 2027",
	"2026-11-21",
	"11/21/2026",
	"876-555-0142",
	"Call 555-0142",
	"+1 876 555 0142",
	"8 7 6, 5 5 5, 0 1 4 2",
	"info@example.com",
	"www.example.com",
	"INV-2026-0042",
	"4111 1111 1111 1111",
	"#12",
	"approx.",
	"12 Main St.",
	"5 lbs.",
	"Tues.",
	"US$5.00",
	"A&B",
	"re-check",
	"$1.5 million",
	"call 911",
	"since 1999",
	"5–9 PM",
];
const WORDS = [
	"the",
	"total",
	"is",
	"Tuesday",
	"at",
	"and",
	"call",
	"us",
	"I'll",
	"okay",
];
const JOINS = [" ", " ", ", ", ". ", " (", ") ", "? ", " – ", "\n", "; ", "  "];
const PAUSES = [
	{ short: ", ", long: ", " },
	{ short: " ... ", long: ". " },
	{ short: "-", long: "--" },
	{ short: " ", long: "; " },
	{ short: "…", long: "…" },
];

function sentence(next: () => number): string {
	const pick = <T>(items: readonly T[]) =>
		items[Math.floor(next() * items.length)] as T;
	let text = "";
	const parts = 2 + Math.floor(next() * 10);
	for (let index = 0; index < parts; index++) {
		if (index > 0) text += pick(JOINS);
		text += next() < 0.6 ? pick(TOKENS) : pick(WORDS);
	}
	return next() < 0.5 ? `${text}.` : text;
}

function renderSentence(seed: number): SpeechRendering {
	const next = seeded(seed);
	const text = sentence(next);
	const pauseTokens = PAUSES[Math.floor(next() * PAUSES.length)];
	return render(text, { dateOrder: "month_day", pauseTokens });
}

/** The words an engine's word timings give back: no pause tokens, single spaces. */
const wordsOnly = (result: SpeechRendering) =>
	spokenWords(result)
		.map((word) => word.text)
		.join(" ");

describe("the heard-prefix API", () => {
	test("6,000 sentences are fully recovered from their own words", () => {
		let recovered = 0;
		for (let seed = 0; seed < 6000; seed++) {
			const result = renderSentence(seed);
			const heard = sourcePrefixForHeardText(result, wordsOnly(result));
			const lower = sourcePrefixForHeardText(
				result,
				wordsOnly(result).toLowerCase(),
			);
			const spoken = sourcePrefixForHeardText(result, result.spoken);
			const counted = sourcePrefixForWords(result, spokenWords(result).length);
			if (
				heard.complete &&
				heard.prefix === result.text &&
				lower.prefix === result.text &&
				spoken.prefix === result.text &&
				counted.prefix === result.text
			)
				recovered++;
		}
		expect(recovered).toBe(6000);
	});

	test.each(Array.from({ length: 120 }, (_, index) => 7000 + index))(
		"seed %i: every word count gives a growing prefix the brain accepts",
		(seed) => {
			const result = renderSentence(seed);
			const words = spokenWords(result);
			let previous = -1;
			for (let count = 0; count <= words.length; count++) {
				const heard = sourcePrefixForWords(result, count);
				expect(result.text.startsWith(heard.prefix)).toBe(true);
				expect(matchWordPrefix(heard.prefix, result.text, false)).toBeDefined();
				expect(heard.prefix.length).toBeGreaterThanOrEqual(previous);
				previous = heard.prefix.length;
				// A segment in the prefix had all of its words heard.
				const lastWord = words[count - 1];
				for (const segment of result.segments.slice(0, heard.segmentsHeard)) {
					if (segment.spokenContentEnd === segment.spokenStart) continue;
					expect(lastWord).toBeDefined();
					expect(segment.spokenContentEnd).toBeLessThanOrEqual(
						lastWord?.spokenEnd ?? -1,
					);
				}
				// "complete" only when every word was heard.
				expect(heard.complete).toBe(count === words.length);
				// The same words as heard text give the same answer.
				const asText = words
					.slice(0, count)
					.map((word) => word.text)
					.join(" ");
				expect(sourcePrefixForHeardText(result, asText)).toEqual(heard);
				// Marks after each segment give the same answer at the segment boundary.
				if (count > 0 && lastWord !== undefined)
					expect(
						sourcePrefixForSegments(result, lastWord.segment + 1).prefix.length,
					).toBeGreaterThanOrEqual(heard.prefix.length);
			}
		},
	);

	test("a phone read-back heard as words, without pause tokens", () => {
		const result = render("I have 876-555-0142. Is that right?");
		const heard =
			"I have eight seven six five five five zero one four two. Is that right?";
		expect(sourcePrefixForHeardText(result, heard)).toEqual({
			prefix: "I have 876-555-0142. Is that right?",
			segmentsHeard: result.segments.length,
			complete: true,
		});
		expect(sourcePrefixForHeardText(result, heard.toLowerCase()).complete).toBe(
			true,
		);
		expect(
			sourcePrefixForHeardText(result, "i  have eight seven six five").prefix,
		).toBe("I have ");
	});

	test("SPR-6: an absorbed full stop never drops the token", () => {
		const result = render("Your appointment is Tuesday at 10:30 a.m.");
		const heard = sourcePrefixForHeardText(
			result,
			"Your appointment is Tuesday at ten thirty in the morning",
		);
		expect(heard.prefix).toBe("Your appointment is Tuesday at 10:30 a.m.");
		expect(heard.complete).toBe(true);
		const lengthCut = sourcePrefixForLength(result, result.spoken.length - 1);
		expect(lengthCut.prefix).toBe("Your appointment is Tuesday at 10:30 a.m.");
		expect(lengthCut.complete).toBe(true);
	});

	test("a half-heard amount or a part-heard last word is not heard", () => {
		const result = render("Your total is $1,249.50 today.");
		expect(
			sourcePrefixForHeardText(
				result,
				"Your total is one thousand two hundred forty-nine dollars",
			),
		).toEqual({ prefix: "Your total is ", segmentsHeard: 6, complete: false });
		expect(
			sourcePrefixForHeardText(
				result,
				"Your total is one thousand two hundred forty-nine dollars and fifty cents tod",
			).prefix,
		).toBe("Your total is $1,249.50 ");
		expect(sourcePrefixForHeardText(result, "Your total was").prefix).toBe(
			"Your total ",
		);
		expect(sourcePrefixForHeardText(result, "").prefix).toBe("");
	});

	test("by segments: the count of segments a transport saw marks for", () => {
		const result = render("Pay $5.00 now.");
		expect(sourcePrefixForSegments(result, 0)).toEqual({
			prefix: "",
			segmentsHeard: 0,
			complete: false,
		});
		expect(sourcePrefixForSegments(result, 3).prefix).toBe("Pay $5.00 ");
		expect(sourcePrefixForSegments(result, 99).complete).toBe(true);
		expect(sourcePrefixForSegments(result, Number.NaN).prefix).toBe("");
	});

	test("by length: kept for a transport that counts characters of spoken", () => {
		const result = render("Pay $5.00 today.");
		expect(sourcePrefixForLength(result, -3).prefix).toBe("");
		expect(sourcePrefixForLength(result, 10_000).prefix).toBe(
			"Pay $5.00 today.",
		);
		expect(sourcePrefixForLength(result, Number.NaN).prefix).toBe("");
	});

	test("SSML marks name the segment index after each segment with words", () => {
		const result = render("Pay $5.00.");
		expect(toSsml(result, { marks: true })).toBe(
			'<speak>Pay<mark name="s0"/> five dollars<mark name="s2"/>.</speak>',
		);
	});

	test("SPR-21: a long digit run is flagged as not speakable", () => {
		const result = render("Card 4111 1111 1111 1111 noted.");
		const run = result.segments.find((s) => s.kind === "untouched");
		expect(run?.speakable).toBe(false);
		expect(result.segments.filter((s) => s.speakable === false).length).toBe(1);
	});
});
