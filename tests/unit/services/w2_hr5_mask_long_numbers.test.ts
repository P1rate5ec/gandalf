// HR-5 (the need line's long-number rule, the coordinator's ruling): `maskLongNumbers` treats digit
// groups separated by any run of spaces and/or punctuation (comma, slash, backslash, semicolon,
// colon, dot, a dash of any kind, parentheses, plus, underscore, pipe) and/or the standalone word
// "and" (any case) as ONE sequence. Seven or more digits in all: the whole sequence, inner
// separators included and nothing outside it (a "(" or "+" directly before the first group is
// inside; punctuation after the last group is outside), becomes "[number removed]"; six or fewer: kept
// unchanged with its separators. Any other word between two groups ends the sequence.
// Today only spaces, dashes and dots join (OP-34): the joiners new to the ruling fail; the ones
// that join today, and the ordinary phrases, are labelled pins. Results are compared in the text's
// normal form (normalizeSpokenText), as maskLongNumbers returns it.
import { describe, expect, test } from "vitest";
import {
	maskLongNumbers,
	NUMBER_REMOVED_MARK,
	normalizeSpokenText,
} from "../../../src/domain/safety/index.js";

const M = NUMBER_REMOVED_MARK;
const G1 = `4${"1".repeat(3)}`;
const G = "1".repeat(4);

/** Each joiner between two groups; `today` when today's rule already joins with it. */
const JOINERS: [string, string, boolean][] = [
	["a comma", ",", false],
	["a comma and a space", ", ", false],
	["a slash", "/", false],
	["a slash with spaces", " / ", false],
	["a backslash", "\\", false],
	["a semicolon", "; ", false],
	["a colon", ":", false],
	["a colon and a space", ": ", false],
	["a closing parenthesis and a space", ") ", false],
	["an opening parenthesis", "(", false],
	["a plus", "+", false],
	["an underscore", "_", false],
	["a pipe with spaces", " | ", false],
	['the word "and"', " and ", false],
	['the word "AND"', " AND ", false],
	['the word "And" after a comma', ", And ", false],
	["several punctuation marks and spaces", " ,; ", false],
	["a dot", ".", true],
	["a dash", "-", true],
	["a dash with spaces", " - ", true],
	["an en dash", "–", true],
	["an em dash", "—", true],
	["a minus sign", "−", true],
	["a space", " ", true],
];

describe("HR-5: every joiner of the ruling makes one sequence", () => {
	for (const [label, j, today] of JOINERS)
		test(`HR-5a${today ? " pin" : ""}, ${label}: six digits kept as written, seven hidden whole, nothing outside the sequence touched`, () => {
			const six = `123${j}456`;
			const seven = `123${j}4567`;
			expect(maskLongNumbers(six), JSON.stringify(six)).toBe(
				normalizeSpokenText(six),
			);
			expect(maskLongNumbers(seven), JSON.stringify(seven)).toBe(M);
			expect(maskLongNumbers(`call ${seven} today`)).toBe(`call ${M} today`);
		});
});

/** Mixed joiners and digit words: [text, masked]. All fail today. */
const MIXED: [string, string][] = [
	["416, 555/0101", M],
	["416; 555: 0101", M],
	["416 and 555-0101", M],
	["call 416 / 555 | 0101 now", `call ${M} now`],
	["416\\555_0101", M],
	[`card ${[G1, G, G].join(", ")}`, `card ${M}`],
	["four one six, five five five, zero one zero one", M],
	["1 | 2 | 3 | 4 | 5 | 6 | 7", M],
	["12 and 34 and 567", M],
	["numbers 416 555 0101 and 647 555 0199", `numbers ${M}`],
	// A "(" or "+" directly before the first group is inside the replacement; punctuation after the
	// last group stays outside (the coordinator's ruling, 2026-11-17).
	["(416) 555-0101", M],
	["+1 (416) 555-0101", M],
	["+1 416 555 0101", M],
	["call +1 (416) 555-0101.", `call ${M}.`],
	["reach me (416) 555:0101, after work", `reach me ${M}, after work`],
	["call 416, 555, 0101.", `call ${M}.`],
	["unit 1234, 567, then the roof", `unit ${M}, then the roof`],
	// "and" joins; any other word ends the sequence.
	["between 123456 and 7", `between ${M}`],
	["1234, 567 or 89", `${M} or 89`],
];

describe("HR-5: mixed joiners", () => {
	for (const [text, masked] of MIXED)
		test(`HR-5b ${JSON.stringify(text)} -> ${JSON.stringify(masked)}`, () => {
			expect(maskLongNumbers(text)).toBe(masked);
		});
});

/** Ordinary phrases: kept unchanged (pins: they pass today and must stay). */
const KEPT = [
	"2 bathrooms and 3 bedrooms",
	"3/4 inch",
	"1,200 square feet",
	"at 5:30",
	"12/25",
	"2 bathrooms 3 bedrooms 15 windows",
	"between 123456 or 7",
	"on 12/25, 3/4 inch pipe",
	"",
];

describe("HR-5: ordinary numbers stay", () => {
	for (const text of KEPT)
		test(`HR-5c pin, kept: ${JSON.stringify(text)}`, () => {
			expect(maskLongNumbers(text)).toBe(text);
		});

	test("HR-5c pin: another word between groups ends the sequence (only the long one is hidden)", () => {
		expect(maskLongNumbers("2 bathrooms 3 bedrooms 15 windows 1234567")).toBe(
			`2 bathrooms 3 bedrooms 15 windows ${M}`,
		);
	});

	test("HR-5d pin: masking twice equals masking once, for every text here", () => {
		const all = [
			...KEPT,
			...MIXED.map(([t]) => t),
			...JOINERS.flatMap(([, j]) => [`123${j}456`, `123${j}4567`]),
		];
		for (const text of all)
			expect(maskLongNumbers(maskLongNumbers(text)), text).toBe(
				maskLongNumbers(text),
			);
	});
});
