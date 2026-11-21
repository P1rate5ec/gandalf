import { describe, expect, test } from "vitest";
import {
	type SpeechRendering,
	sourcePrefixForHeardText,
	sourcePrefixForLength,
} from "../../../src/domain/speech/index.js";
import { matchWordPrefix } from "../../../src/receptionist/spoken_prefix.js";
import { render, seeded } from "./support.js";

/** Written tokens of every kind; each must be heard whole or not at all. */
const TOKENS = [
	"$1,249.50",
	"-$5.00",
	"1,249.50 EUR",
	"$0.50",
	"8.25%",
	"25%",
	"12,345",
	"3rd",
	"12 ft",
	"2x4",
	"3/4 inch",
	"10'6\"",
	"10:30 AM",
	"14:00",
	"November 17th, 2027",
	"2026-11-21",
	"11/21/2026",
	"876-555-0142",
	"+1 876 555 0142",
	"8 7 6, 5 5 5, 0 1 4 2",
	"info@example.com",
	"www.example.com",
	"INV-2026-0042",
	"4111 1111 1111 1111",
	"#12",
	"approx.",
	"US$5.00",
] as const;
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
	"re-check",
	"okay",
] as const;
const JOINS = [
	" ",
	" ",
	" ",
	", ",
	". ",
	" (",
	") ",
	"? ",
	" – ",
	"\n",
] as const;

interface Sentence {
	text: string;
	/** Source spans of the tokens placed in the sentence. */
	tokens: Array<{ start: number; end: number }>;
}

function pick<T>(items: readonly T[], next: () => number): T {
	return items[Math.floor(next() * items.length)] as T;
}

function sentence(next: () => number): Sentence {
	let text = "";
	const tokens: Sentence["tokens"] = [];
	const parts = 3 + Math.floor(next() * 12);
	// Two tokens never stand next to each other: digits a single space apart are one run of
	// digits to the scanner (13 or more of them are left as written; see phone.test.ts).
	let lastWasToken = false;
	for (let index = 0; index < parts; index++) {
		if (index > 0) text += pick(JOINS, next);
		const isToken: boolean = !lastWasToken && next() < 0.7;
		lastWasToken = isToken;
		if (isToken) {
			const token = pick(TOKENS, next);
			tokens.push({ start: text.length, end: text.length + token.length });
			text += token;
		} else {
			text += pick(WORDS, next);
		}
	}
	return { text, tokens };
}

const SEEDS = Array.from({ length: 150 }, (_, index) => 1000 + index);

/** Spans left as written because they may hold a card number (they may join two tokens). */
const protectedSpans = (result: SpeechRendering) =>
	result.notes.filter((note) => note.kind === "long_digit_run");
const heard = (result: SpeechRendering, text: string) =>
	sourcePrefixForHeardText(result, text).prefix;
const atLength = (result: SpeechRendering, cut: number) =>
	sourcePrefixForLength(result, cut).prefix;

describe("the mapping from spoken words back to the source text", () => {
	test.each(SEEDS)("seed %i: every property holds at every cut", (seed) => {
		const next = seeded(seed);
		const { text, tokens } = sentence(next);
		const result = render(text, { dateOrder: "month_day" });

		// Deterministic.
		expect(render(text, { dateOrder: "month_day" })).toEqual(result);
		// Concatenated segments are the spoken text; spans are ordered, gapless and cover the source.
		expect(result.segments.map((s) => s.spoken).join("")).toBe(result.spoken);
		let spokenAt = 0;
		let sourceAt = 0;
		for (const segment of result.segments) {
			expect(segment.spokenStart).toBe(spokenAt);
			expect(segment.sourceStart).toBe(sourceAt);
			expect(segment.spokenEnd - segment.spokenStart).toBe(
				segment.spoken.length,
			);
			expect(segment.sourceEnd).toBeGreaterThan(segment.sourceStart);
			spokenAt = segment.spokenEnd;
			sourceAt = segment.sourceEnd;
		}
		expect(spokenAt).toBe(result.spoken.length);
		expect(sourceAt).toBe(text.length);
		// Every generated token is one segment (never split across two). A run left as written
		// for the card rule may hold several tokens; it is one segment too.
		const kept = protectedSpans(result);
		for (const token of tokens) {
			const inside = result.segments.filter(
				(s) => s.sourceStart < token.end && s.sourceEnd > token.start,
			);
			expect(inside.length).toBe(1);
			if (
				kept.some(
					(n) => n.sourceStart <= token.start && n.sourceEnd >= token.end,
				)
			)
				expect(inside[0]?.speakable).toBe(false);
		}
		// All of it heard gives all of it back.
		expect(heard(result, result.spoken)).toBe(text);
		expect(heard(result, "")).toBe("");

		let previous = 0;
		for (let cut = 0; cut <= result.spoken.length; cut++) {
			const prefix = atLength(result, cut);
			// The brain accepts it as a word-prefix of what it emitted (K-07), as a full report.
			expect(matchWordPrefix(prefix, text, false)).toBeDefined();
			// A true prefix of the source, growing with what was heard.
			expect(text.startsWith(prefix)).toBe(true);
			expect(prefix.length).toBeGreaterThanOrEqual(previous);
			previous = prefix.length;
			// It never ends inside a token.
			for (const token of tokens) {
				expect(prefix.length > token.start && prefix.length < token.end).toBe(
					false,
				);
			}
			// A segment whose last letter or digit was not reached is not in the prefix.
			const partial = result.segments.find(
				(s) => s.spokenStart < cut && s.spokenContentEnd > cut,
			);
			if (partial !== undefined) {
				expect(prefix.length).toBeLessThanOrEqual(partial.sourceStart);
			}
			// What is in the prefix was heard: its last letter or digit is at or before the cut.
			const last = result.segments.findLast(
				(s) =>
					s.sourceEnd <= prefix.length && s.spokenContentEnd > s.spokenStart,
			);
			expect(
				last === undefined ? 0 : last.spokenContentEnd,
			).toBeLessThanOrEqual(cut);
		}
	});

	test.each(SEEDS.slice(0, 60))(
		"seed %i: an already spoken sentence is rendered unchanged",
		(seed) => {
			const { text } = sentence(seeded(seed));
			const once = render(text, { dateOrder: "month_day" }).spoken;
			expect(render(once, { dateOrder: "month_day" }).spoken).toBe(once);
		},
	);

	test("a half-spoken amount or phone number is not heard", () => {
		const result = render(
			"Your total is $1,249.50 and your number is 876-555-0142. Is that right?",
		);
		const amount =
			"one thousand two hundred forty-nine dollars and fifty cents";
		const cutInAmount = result.spoken.indexOf(amount) + amount.length - 6;
		expect(atLength(result, cutInAmount)).toBe("Your total is ");
		const cutAfterDollars = result.spoken.indexOf("dollars") + "dollars".length;
		expect(atLength(result, cutAfterDollars)).toBe("Your total is ");
		const cutInPhone = result.spoken.indexOf("five five five") + 4;
		expect(atLength(result, cutInPhone)).toBe(
			"Your total is $1,249.50 and your number is ",
		);
		const cutAfterPhone =
			result.spoken.indexOf("zero one four two") + "zero one four two".length;
		expect(atLength(result, cutAfterPhone)).toBe(
			"Your total is $1,249.50 and your number is 876-555-0142. ",
		);
	});

	test("the prefix never stops inside a word as the brain counts words", () => {
		const result = render("I'll re-check A&B and call (876) 555-0142.");
		const cut = (words: string) => heard(result, words);
		// "re-check" is one word to the brain: half of it is none of it.
		expect(cut("I'll re")).toBe("I'll ");
		expect(cut("I'll re-")).toBe("I'll ");
		expect(cut("I'll re-check")).toBe("I'll re-check ");
		// "A&B" is one word; "A and" is not "A&B".
		expect(cut("I'll re-check A and")).toBe("I'll re-check ");
		expect(cut("I'll re-check A and B")).toBe("I'll re-check A&B ");
		// Only the closing full stop is missing: everything was heard.
		const all = result.spoken;
		expect(cut(all.slice(0, -1))).toBe(
			"I'll re-check A&B and call (876) 555-0142.",
		);
	});

	test("a plain word half heard is not in the prefix", () => {
		const result = render("Someone will call you back.");
		expect(heard(result, "Someone will ca")).toBe("Someone will ");
		expect(heard(result, "Someone will call")).toBe("Someone will call ");
	});

	test("text that is not a prefix of what was sent counts only up to where it agrees", () => {
		const result = render("Pay $5.00 today.");
		expect(heard(result, "Pay five dollars tomorrow")).toBe("Pay $5.00 ");
		expect(heard(result, "Something else")).toBe("");
		expect(atLength(result, -3)).toBe("");
		expect(atLength(result, 10_000)).toBe("Pay $5.00 today.");
		expect(atLength(result, Number.NaN)).toBe("");
	});
});
