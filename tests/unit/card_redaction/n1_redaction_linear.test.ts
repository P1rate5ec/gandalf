// Sweep C, N1: the pin that the card redaction's span finder does work in proportion to the
// length of a run, not to its square.
//
// No clock is read. The work is COUNTED: each group handed to `findCardSpans` reports every read
// of its `digits` (the one thing the finder must read to weigh a window), and the count is held
// to a fixed number of reads per group. The old finder read a run of n spaced zeros about n * n / 2
// times (it scanned the rest of the run again after every card found); the bound below is a
// constant per group at every length, so growth with the square fails it whatever the machine.
//
// Why the constant: a window holds at most 19 digits, so weighing the windows that start at one
// group reads at most 20 groups, and the finder makes one pass per card length (13 to 19, seven
// passes): at most 140 reads per group. 150 leaves room for a read or two per group elsewhere.
import { describe, expect, test } from "vitest";
import {
	CARD_REDACTION_MARK,
	findCardSpans,
	type Group,
	redactCardNumbers,
} from "../../../src/domain/safety/redact_card_numbers.js";
import { luhnDigits, seeded } from "./n1_support.js";

const READS_PER_GROUP = 150;

/** A run with one group per entry of `digits`, whose `digits` reads are counted. */
function countedRun(digits: readonly string[]): {
	run: Group[];
	reads: () => number;
} {
	let reads = 0;
	const run = digits.map((digit, index): Group => {
		const group = { start: index * 2, end: index * 2 + 1 };
		Object.defineProperty(group, "digits", {
			enumerable: true,
			get: () => {
				reads++;
				return digit;
			},
		});
		return group as Group;
	});
	return { run, reads: () => reads };
}

/** The shapes that made the old finder slow, and one that never did (no valid window at all). */
const SHAPES: { label: string; digits: (length: number) => string[] }[] = [
	{
		label: "spaced zeros (every window of 13 to 19 is valid)",
		digits: (length) => Array.from({ length }, () => "0"),
	},
	{
		label: "spaced random digits (about one window in ten is valid)",
		digits: (length) => {
			const random = seeded(31);
			return Array.from({ length }, () => String(Math.floor(random() * 10)));
		},
	},
	{
		label: "one 16-digit number said over and over",
		digits: (length) => {
			const number = luhnDigits(seeded(5), 16);
			return Array.from({ length }, (_, i) => number[i % 16] ?? "0");
		},
	},
	{
		label: "spaced ones (no window is valid)",
		digits: (length) => Array.from({ length }, () => "1"),
	},
	// Review SCR-3: groups of several digits, as a number is usually written. A window of such
	// groups steps over most lengths without landing on them (four 4-digit groups: 4, 8, 12, 16),
	// so the finder must stop a window as soon as it holds more digits than the length it looks
	// for. Without that stop every pass reads on to the end of the run. All ones: no valid window.
	{
		label: "4-digit groups (no window is valid)",
		digits: (length) => Array.from({ length }, () => "1111"),
	},
	{
		label: "3-digit groups (no window is valid)",
		digits: (length) => Array.from({ length }, () => "111"),
	},
	{
		label: "5-digit and 2-digit groups in turn (no window is valid)",
		digits: (length) =>
			Array.from({ length }, (_, i) => (i % 2 === 0 ? "11111" : "11")),
	},
];

describe("N1: the span finder reads a bounded number of groups per group of the run", () => {
	describe.each(SHAPES)("$label", ({ digits }) => {
		test.each([500, 4_000, 32_000])(
			"%d groups: at most 150 reads of `digits` per group",
			(length) => {
				const { run, reads } = countedRun(digits(length));
				findCardSpans(run);
				expect(reads()).toBeGreaterThan(0);
				expect(reads()).toBeLessThanOrEqual(READS_PER_GROUP * length);
			},
		);
	});
});

describe("N1: a long run of spaced digits is redacted whole", () => {
	// 50,000 spaced zeros: each 19 in a row is a valid window, taken from the left; the last 11
	// are too few to be a card and stay. The old implementation needed minutes for this input.
	test("50,000 spaced zeros: 2,631 numbers removed, the last 11 zeros kept", () => {
		const length = 50_000;
		const text = Array.from({ length }, () => "0").join(" ");
		const result = redactCardNumbers(text);
		const cards = Math.floor(length / 19);
		const left = length - cards * 19;
		expect(cards).toBe(2_631);
		expect(left).toBe(11);
		expect(result.redactions).toBe(cards);
		expect(result.text).toBe(
			`${Array.from({ length: cards }, () => CARD_REDACTION_MARK).join(" ")} ${Array.from({ length: left }, () => "0").join(" ")}`,
		);
	});

	test("a real-looking number after 40,000 spaced digits that hold no card is still removed", () => {
		const filler = Array.from({ length: 40_000 }, () => "1").join(" ");
		const result = redactCardNumbers(`${filler} x 4111 1111 1111 1111`);
		expect(result.redactions).toBe(1);
		expect(result.text).toBe(`${filler} x ${CARD_REDACTION_MARK}`);
	});
});
