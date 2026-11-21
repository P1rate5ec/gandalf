import { describe, expect, test } from "vitest";
import { normalizeSpokenText } from "../../../src/domain/safety/normalize_text.js";
import {
	passesLuhn,
	redactCardNumbers,
} from "../../../src/domain/safety/redact_card_numbers.js";
import { normalisedView } from "../../../src/domain/speech/card_grammar.js";
import type { SpeechRendering } from "../../../src/domain/speech/index.js";
import { noteKinds, render, say, seeded } from "./support.js";

/**
 * SPR-3: the protected-run pass mirrors the card redactor's own group-and-gap grammar
 * (src/domain/safety/redact_card_numbers.ts), without the Luhn test. The grammar is not
 * exported there, so this file ties the two together: every string the redactor redacts, and
 * every same-shape Luhn-invalid one, is left as written here and flagged.
 */

const DIGIT_NAMES = [
	"zero",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
];

/** True when every segment touching [start, end) is a flagged, untouched copy of the source. */
function leftWhole(
	result: SpeechRendering,
	start: number,
	end: number,
): boolean {
	const touching = result.segments.filter(
		(s) => s.sourceStart < end && s.sourceEnd > start,
	);
	if (touching.length === 0) return false;
	const flagged = result.notes.filter((n) => n.kind === "long_digit_run");
	return touching.every(
		(s) =>
			s.kind === "untouched" &&
			s.speakable === false &&
			s.spoken === result.text.slice(s.sourceStart, s.sourceEnd) &&
			flagged.some(
				(n) => n.sourceStart <= s.sourceStart && n.sourceEnd >= s.sourceEnd,
			),
	);
}

function luhnDigit(body: string): string {
	for (let digit = 0; digit <= 9; digit++)
		if (passesLuhn(body + String(digit))) return String(digit);
	return "0";
}

/** A 13-19 digit number, Luhn-valid or not. */
function cardNumber(next: () => number, valid: boolean): string {
	const length = 13 + Math.floor(next() * 7);
	let body = "";
	for (let index = 0; index < length - 1; index++)
		body += String(Math.floor(next() * 10));
	const check = luhnDigit(body);
	return body + (valid ? check : String((Number(check) + 1) % 10));
}

type Shape = (digits: string, next: () => number) => string;

const groupsOf = (digits: string, size: number): string[] =>
	digits.match(new RegExp(`.{1,${size}}`, "g")) ?? [];
const spelled = (group: string) =>
	[...group].map((d) => DIGIT_NAMES[Number(d)]).join(" ");

/** The 18 shapes the review found rendered, and more of the redactor's grammar. */
const SHAPES: Array<[string, Shape]> = [
	["fours, spaces", (d) => groupsOf(d, 4).join(" ")],
	["fours, comma and space", (d) => groupsOf(d, 4).join(", ")],
	["fours, space dash space", (d) => groupsOf(d, 4).join(" - ")],
	["fours, two spaces", (d) => groupsOf(d, 4).join("  ")],
	["fours, three spaces", (d) => groupsOf(d, 4).join("   ")],
	["fours, line breaks", (d) => groupsOf(d, 4).join("\n")],
	["fours, CRLF", (d) => groupsOf(d, 4).join("\r\n")],
	["fours, full stop and space", (d) => groupsOf(d, 4).join(". ")],
	["fours, and", (d) => groupsOf(d, 4).join(" and ")],
	["fours, dash word", (d) => groupsOf(d, 4).join(" dash ")],
	["fours, then", (d) => groupsOf(d, 4).join(" then ")],
	["fours, comma and", (d) => groupsOf(d, 4).join(", and ")],
	["fours, hyphen", (d) => groupsOf(d, 4).join("-")],
	["fours, slash", (d) => groupsOf(d, 4).join("/")],
	["fours, tab", (d) => groupsOf(d, 4).join("\t")],
	["threes, dots", (d) => groupsOf(d, 3).join(".")],
	["single digits two spaces apart", (d) => [...d].join("  ")],
	["single digits, commas", (d) => [...d].join(", ")],
	[
		"four six five",
		(d) => [d.slice(0, 4), d.slice(4, 10), d.slice(10)].join(" "),
	],
	[
		"digit words mixed with digits",
		(d) => {
			const groups = groupsOf(d, 4);
			const last = groups.pop() ?? "";
			return [...groups, spelled(last)].join(" ");
		},
	],
	["all digit words", (d) => spelled(d)],
	[
		"double and triple words",
		(d) =>
			groupsOf(d, 2)
				.map((pair) =>
					pair.length === 2 && pair[0] === pair[1]
						? `double ${DIGIT_NAMES[Number(pair[0])]}`
						: pair,
				)
				.join(" "),
	],
	[
		"full-width digits",
		(d) => [...d].map((c) => String.fromCharCode(0xff10 + Number(c))).join(""),
	],
	["zero-width spaces", (d) => groupsOf(d, 4).join("​")],
	["no-break spaces", (d) => groupsOf(d, 4).join(" ")],
	["en dashes", (d) => groupsOf(d, 4).join(" – ")],
	["upper-case words", (d) => spelled(d).toUpperCase()],
	["unbroken", (d) => d],
];

const FRAMES = [
	(x: string) => x,
	(x: string) => `My card is ${x}.`,
	(x: string) => `Call me at ${x} thanks`,
	(x: string) => `(528) ${x}, ok`,
	(x: string) => `Pay $5.00 with ${x} today`,
];

describe("SPR-3: card-like runs, mirrored on the redactor's grammar", () => {
	test.each(SHAPES)(
		"%s: redacted there, left whole and flagged here",
		(_name, shape) => {
			const next = seeded(_name.length * 7919);
			let redacted = 0;
			for (let round = 0; round < 40; round++) {
				for (const valid of [true, false]) {
					const frame = FRAMES[round % FRAMES.length] ?? FRAMES[0];
					const number = shape(cardNumber(next, valid), next);
					const text = frame === undefined ? number : frame(number);
					const start = text.indexOf(number);
					const result = render(text);
					if (valid && redactCardNumbers(text).redactions > 0) redacted++;
					// Every digit of the number, valid or not, stays exactly as written.
					expect(leftWhole(result, start, start + number.length)).toBe(true);
				}
			}
			// The shape is one the redactor itself recognises.
			expect(redacted).toBeGreaterThan(30);
		},
	);

	test.each([
		["2324, 0823, 8076, 1083"],
		["2817 - 1837 - 0117 - 6482"],
		["2425  7108  7223  7372"],
		["5046\n4260\n1208\n0661"],
		["2180. 5102. 8167. 5070"],
		["7466 and 9553 and 2083 and 7922"],
		["7366 5446 7768 nine seven zero five"],
	])("the review's examples are said as written: %s", (written) => {
		expect(say(written)).toBe(written);
		expect(noteKinds(written)).toContain("long_digit_run");
	});

	test("a phone then a number: the redactor's run is kept, the bracketed code is not in it", () => {
		// The redactor's gap does not hold a bracket, so its run starts at 381.
		const result = render("(528) 381-0397, 814244");
		expect(result.spoken.endsWith(" 381-0397, 814244")).toBe(true);
		expect(leftWhole(result, 6, result.text.length)).toBe(true);
	});

	test("any string the redactor redacts keeps a flagged, untouched run here", () => {
		const next = seeded(20261121);
		const noise = [
			"call",
			"and",
			"then",
			"dash",
			"the",
			"one",
			"double",
			"5",
			"42",
			"$",
			"-",
			",",
			"/",
			".",
			"  ",
			"\n",
			"x",
			"is",
		];
		let redactedCount = 0;
		for (let round = 0; round < 3000; round++) {
			const parts: string[] = [];
			const count = 2 + Math.floor(next() * 10);
			for (let index = 0; index < count; index++)
				parts.push(noise[Math.floor(next() * noise.length)] ?? "");
			const shape = SHAPES[Math.floor(next() * SHAPES.length)];
			const number = (shape?.[1] ?? ((d: string) => d))(
				cardNumber(next, true),
				next,
			);
			const at = Math.floor(next() * (parts.length + 1));
			parts.splice(at, 0, number);
			const text = parts.join(" ");
			const result = render(text);
			if (redactCardNumbers(text).redactions === 0) continue;
			redactedCount++;
			expect(result.notes.some((n) => n.kind === "long_digit_run")).toBe(true);
			const start = text.indexOf(number);
			expect(leftWhole(result, start, start + number.length)).toBe(true);
		}
		expect(redactedCount).toBeGreaterThan(2000);
	});

	test("the boundaries of the grammar: a gap of 24 characters joins, 25 does not", () => {
		const join = (gap: number) => `4111${" ".repeat(gap)}1111 1111 1111`;
		expect(noteKinds(join(24))).toContain("long_digit_run");
		expect(noteKinds(join(25))).not.toContain("long_digit_run");
	});

	test("a separator word joins groups of at most 6 digits", () => {
		expect(noteKinds("123456 and 654321 and 9")).toContain("long_digit_run");
		expect(noteKinds("1234567 and 123456")).not.toContain("long_digit_run");
		expect(noteKinds("1234567 123456")).toContain("long_digit_run");
	});

	test("13 digits are protected, 12 are not", () => {
		expect(noteKinds("4111 1111 1111 1")).toContain("long_digit_run");
		expect(noteKinds("4111 1111 1111")).not.toContain("long_digit_run");
	});

	test("a run is widened to whole words, so a token is never cut in two", () => {
		const result = render("Pay $1,249.50 and 876-555-0142.");
		const kept = result.segments.filter((s) => s.kind === "untouched");
		expect(kept.map((s) => s.spoken)).toEqual(["$1,249.50 and 876-555-0142."]);
	});

	test("the normalised view is the redactor's normal form, position by position", () => {
		const alphabet = [
			..."0123456789 ,.-/\nabcdefonetwhrsivx$()",
			"́",
			"̧",
			"​",
			"‍",
			"­",
			"‮",
			" ",
			"　",
			"–",
			"−",
			"４",
			"٤",
			"१",
			"①",
			"½",
			"ﬁ",
			"é",
			"é",
			"𝟜",
			"\ud83d",
			"\udc00",
			"👍",
			"ｏｎｅ",
		];
		const next = seeded(99);
		for (let round = 0; round < 4000; round++) {
			let text = "";
			const length = Math.floor(next() * 40);
			for (let index = 0; index < length; index++)
				text += alphabet[Math.floor(next() * alphabet.length)];
			const view = normalisedView(text);
			expect(view.text).toBe(normalizeSpokenText(text));
			expect(view.from.length).toBe(view.text.length);
			for (let index = 0; index < view.text.length; index++) {
				const from = view.from[index] ?? -1;
				const to = view.to[index] ?? -1;
				expect(from).toBeGreaterThanOrEqual(0);
				expect(to).toBeGreaterThan(from);
				expect(to).toBeLessThanOrEqual(text.length);
				if (index > 0)
					expect(from).toBeGreaterThanOrEqual(view.from[index - 1] ?? 0);
			}
		}
	});
});
