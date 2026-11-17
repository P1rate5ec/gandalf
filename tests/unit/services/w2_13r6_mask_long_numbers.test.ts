// OP-34 (regression pins, the coordinator's refinement of round 5 written without a proof first):
// `maskLongNumbers`, the need line's number rule, as a pure function. A number SEQUENCE is digits
// and digit words joined only by spaces, dashes or dots (written or said); a comma, a slash or any
// other word ends it; "double" and "triple" count as 2 and 3 digits. A sequence of 7 or more
// digits becomes "[number removed]"; shorter ones stay. Card-like digits are built at run time.
// Superseded in part by HR-5 (2026-11-17): commas, slashes, other punctuation and the word "and"
// also join a sequence; the pins that relied on them ending one are in SUPERSEDED below and now
// expect one mark (the over-masking of such amounts, ranges and unit numbers is accepted).
import { describe, expect, test } from "vitest";
import {
	MIN_SEQUENCE_DIGITS,
	maskLongNumbers,
	NUMBER_REMOVED_MARK,
} from "../../../src/domain/safety/index.js";

const G1 = `4${"1".repeat(3)}`;
const G = "1".repeat(4);
const M = NUMBER_REMOVED_MARK;

const KEPT: string[] = [
	"2 bathrooms",
	"built in 1998",
	"a 1998 house",
	"unit 12, 45 King St",
	"555010",
	"double four triple one two",
	"",
	"a new roof and the gutters",
];

const HIDDEN: [string, string][] = [
	["call 416 555 0101", `call ${M}`],
	["416-555-0101", M],
	[[G1, G, G].join(" "), M],
	[`${G1}.${G}`, M],
	["5550101", M],
	["four one one one one one one", M],
	["double four triple one two three", M],
	["call 416 555 0101.", `call ${M}.`],
];

/** Pins superseded by HR-5 (2026-11-17): [text, masked, how the old pin was named]. */
const SUPERSEDED: [string, string, string][] = [
	["unit 1234, 567 King St", `unit ${M} King St`, "kept"],
	["1,000,000 dollars", `${M} dollars`, "kept"],
	["12 and 34567", M, "kept"],
	["1998/2005", M, "kept"],
	[
		"my numbers are 416 555 0101 and 647 555 0199",
		`my numbers are ${M}`,
		"hidden",
	],
];

const SEVEN = "1234567".split("");
const WORDS = ["one", "two", "three", "four", "five", "six", "seven"];
/** Each separator form, for the first `n` digits. */
const FORMS: [string, (n: number) => string][] = [
	["no separator", (n) => SEVEN.slice(0, n).join("")],
	[
		"spaces",
		(n) => `${SEVEN.slice(0, 3).join("")} ${SEVEN.slice(3, n).join("")}`,
	],
	[
		"dashes",
		(n) => `${SEVEN.slice(0, 3).join("")}-${SEVEN.slice(3, n).join("")}`,
	],
	[
		"dots",
		(n) => `${SEVEN.slice(0, 3).join("")}.${SEVEN.slice(3, n).join("")}`,
	],
	[
		'said "dash"',
		(n) => `${SEVEN.slice(0, 3).join("")} dash ${SEVEN.slice(3, n).join("")}`,
	],
	[
		'said "hyphen"',
		(n) => `${SEVEN.slice(0, 3).join("")} hyphen ${SEVEN.slice(3, n).join("")}`,
	],
	[
		'said "dot"',
		(n) => `${SEVEN.slice(0, 3).join("")} dot ${SEVEN.slice(3, n).join("")}`,
	],
	[
		'said "space"',
		(n) => `${SEVEN.slice(0, 3).join("")} space ${SEVEN.slice(3, n).join("")}`,
	],
	["digit words", (n) => WORDS.slice(0, n).join(" ")],
	["digit words with dashes", (n) => WORDS.slice(0, n).join("-")],
];

describe("OP-34: maskLongNumbers hides a number sequence of 7 or more digits", () => {
	test("OP-34 regression pin: the threshold is 7 digits", () => {
		expect(MIN_SEQUENCE_DIGITS).toBe(7);
	});

	for (const text of KEPT)
		test(`OP-34 regression pin, kept: ${JSON.stringify(text)}`, () => {
			expect(maskLongNumbers(text)).toBe(text);
		});

	for (const [text, masked] of HIDDEN)
		test(`OP-34 regression pin, hidden: ${JSON.stringify(text)}`, () => {
			expect(maskLongNumbers(text)).toBe(masked);
		});

	for (const [text, masked, was] of SUPERSEDED)
		test(`OP-34 regression pin, ${was}: ${JSON.stringify(text)}, now one mark (superseded by HR-5, 2026-11-17)`, () => {
			expect(maskLongNumbers(text)).toBe(masked);
		});

	for (const [form, make] of FORMS)
		test(`OP-34 regression pin, the boundary in the form ${form}: 6 digits kept, 7 hidden`, () => {
			expect(maskLongNumbers(make(6)), make(6)).toBe(make(6));
			expect(maskLongNumbers(make(7)), make(7)).toBe(M);
		});

	test("OP-34 regression pin: masking twice equals masking once", () => {
		const all = [
			...KEPT,
			...HIDDEN.map(([t]) => t),
			...SUPERSEDED.map(([t]) => t),
			...FORMS.flatMap(([, make]) => [make(6), make(7)]),
		];
		for (const text of all)
			expect(maskLongNumbers(maskLongNumbers(text)), text).toBe(
				maskLongNumbers(text),
			);
	});
});
