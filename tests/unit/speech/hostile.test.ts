import { describe, expect, test } from "vitest";
import {
	resolveSpeechOptions,
	type SpeechRendering,
	sourcePrefixForHeardText,
	sourcePrefixForLength,
} from "../../../src/domain/speech/index.js";
import { renderCounted } from "../../../src/domain/speech/render.js";
import { matchWordPrefix } from "../../../src/receptionist/spoken_prefix.js";
import { CONFIGURED, noteKinds, render, say } from "./support.js";

const OPTIONS = resolveSpeechOptions(CONFIGURED);
const heardAll = (result: SpeechRendering) =>
	sourcePrefixForHeardText(result, result.spoken).prefix;

/** Work is counted (characters stepped over and pattern attempts), never timed. */
function operations(text: string): number {
	return renderCounted(text, OPTIONS).operations;
}

const SHAPES: Array<[string, (n: number) => string]> = [
	["a digit run", (n) => "7".repeat(n)],
	["a letter run", (n) => "a".repeat(n)],
	["money signs", (n) => "$".repeat(n)],
	["dots and letters", (n) => "a.".repeat(n / 2)],
	["at signs", (n) => "a@".repeat(n / 2)],
	["comma digits", (n) => "1,".repeat(n / 2)],
	["spaced digits", (n) => "1 ".repeat(n / 2)],
	["comma spaced digits", (n) => "1, ".repeat(n / 3)],
	["plus signs and digits", (n) => "+1".repeat(n / 2)],
	["open brackets", (n) => "(".repeat(n)],
	[
		"nested punctuation",
		(n) => "([{<\"'".repeat(n / 6) + "'\">}])".repeat(n / 6),
	],
	["slashes and digits", (n) => "1/".repeat(n / 2)],
	["colons and digits", (n) => "10:".repeat(n / 3)],
	["dashes and capitals", (n) => "A-1-".repeat(n / 4)],
	["amounts", (n) => "$1,249.50 ".repeat(n / 10)],
	["web labels", (n) => "www.".repeat(n / 4)],
	["weekday chains", (n) => "Mon-".repeat(n / 4)],
	["street tails", (n) => "1 A St ".repeat(n / 7)],
	["spaces", (n) => " ".repeat(n)],
];

describe("hostile input", () => {
	test.each(SHAPES)("work grows in a straight line: %s", (_name, make) => {
		const small = operations(make(12_000));
		const large = operations(make(96_000));
		// Eight times the text may cost at most eight times the work (plus a little slack).
		expect(large).toBeLessThanOrEqual(small * 8 * 1.05 + 1_000);
		// And the constant is small: a bounded number of attempts per character.
		expect(large).toBeLessThanOrEqual(96_000 * 40);
	});

	test("a 100,000-character digit run is one untouched, flagged segment", () => {
		const digits = "4".repeat(100_000);
		const result = render(digits);
		expect(result.spoken).toBe(digits);
		expect(result.segments.length).toBe(1);
		expect(result.notes.map((n) => n.kind)).toEqual(["long_digit_run"]);
		expect(sourcePrefixForHeardText(result, digits.slice(0, 500)).prefix).toBe(
			"",
		);
		expect(result.segments[0]?.speakable).toBe(false);
	});

	test("a very long sentence keeps every mapping property", () => {
		const text = "Pay $1,249.50 by 10:30 AM or call 876-555-0142. ".repeat(
			2_500,
		);
		const result = render(text);
		expect(result.segments.map((s) => s.spoken).join("")).toBe(result.spoken);
		expect(result.segments.at(-1)?.sourceEnd).toBe(text.length);
		expect(heardAll(result)).toBe(text);
	});

	test.each([
		["full-width digits", "１２３ posts"],
		["full-width money", "＄１，２４９．５０"],
		["Arabic-Indic digits", "٤٥ posts"],
		["mixed digit scripts", "1２3"],
		["mathematical digits", "𝟜𝟚"],
	])("%s are never read as numbers: left as written", (_name, text) => {
		expect(say(text)).toBe(text);
		expect(noteKinds(text)).toContain("non_ascii_digits");
	});

	test.each([
		["full-width", "４１１１１１１１１１１１１１１１"],
		["mathematical", "𝟜".repeat(16)],
		["zero-width joined", "4111​1111​1111​1111"],
		["right-to-left marks", "4111‏1111‏1111‏1111"],
		["non-breaking spaces", "4111 1111 1111 1111"],
		["mixed scripts", "4111 １１１１ 1111 １１１１"],
	])("a card-like run in %s digits stays untouched and flagged", (_n, text) => {
		expect(say(text)).toBe(text);
		expect(noteKinds(text)).toContain("long_digit_run");
	});

	test.each([
		["right-to-left override", "Pay ‮$5.00‬ now"],
		["a zero-width space inside an amount", "$1,2​49.50"],
		["control characters", "a\u0000b\u0007 \u001b[31m$"],
		["a lone surrogate", "ok \ud83d and \udc00 done"],
		["an emoji", "Thanks 👍🏽 bye"],
		["combining marks", "café at 10"],
		["empty", ""],
		["only spaces", "   \t\n  "],
		["unbalanced brackets", "((([[[{{{ $ ) ] }"],
		["a line of symbols", "@#&/-–—+%$€£"],
	])("total on %s: never throws, covers the source", (_name, text) => {
		const result = render(text);
		expect(result.segments.map((s) => s.spoken).join("")).toBe(result.spoken);
		expect(result.segments.at(-1)?.sourceEnd ?? 0).toBe(text.length);
		expect(heardAll(result)).toBe(text);
	});

	test("a direction mark inside an amount means it is not read as an amount", () => {
		expect(say("$1,2​49.50")).toBe("$1,2​49.50");
		expect(say("12‏:30 PM")).toBe("12‏:30 PM");
	});

	test("an emoji is never split between two segments", () => {
		const result = render("ok 👍🏽 5");
		for (const segment of result.segments) {
			const first = segment.spoken.charCodeAt(0);
			expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
		}
		expect(result.spoken).toBe("ok 👍🏽 five");
	});

	test("seeded random strings from a hostile alphabet never break the mapping", () => {
		const alphabet = [
			..."0123456789$€.,:/-–+()@#&%'\" \n\tabxAMPStonv１٤‏\u0000",
		];
		let state = 42;
		const next = () => {
			state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
			return state / 4294967296;
		};
		for (let round = 0; round < 400; round++) {
			let text = "";
			const length = Math.floor(next() * 60);
			for (let index = 0; index < length; index++)
				text += alphabet[Math.floor(next() * alphabet.length)];
			const result = render(text, { dateOrder: "month_day" });
			expect(result.segments.map((s) => s.spoken).join("")).toBe(result.spoken);
			expect(result.segments.at(-1)?.sourceEnd ?? 0).toBe(text.length);
			let sourceAt = 0;
			for (const segment of result.segments) {
				expect(segment.sourceStart).toBe(sourceAt);
				sourceAt = segment.sourceEnd;
			}
			expect(heardAll(result)).toBe(text);
			// At every cut the prefix is one the brain's own check accepts, and it only grows.
			let previous = 0;
			for (let cut = 0; cut <= result.spoken.length; cut++) {
				const prefix = sourcePrefixForLength(result, cut).prefix;
				expect(text.startsWith(prefix)).toBe(true);
				expect(prefix.length).toBeGreaterThanOrEqual(previous);
				expect(matchWordPrefix(prefix, text, false)).toBeDefined();
				previous = prefix.length;
			}
			// A run of 13 or more digits in the source is still there, digit for digit.
			for (const run of text.match(/[0-9]{13,}/g) ?? [])
				expect(result.spoken).toContain(run);
		}
	});
});
