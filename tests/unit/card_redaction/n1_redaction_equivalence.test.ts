// Sweep C, N1: the card redaction (src/domain/safety/redact_card_numbers.ts) took time with the
// square of the length of a long run of spaced digits. The step was `findCardSpans`: it scanned a
// whole run for its best Luhn-valid window, then called itself on the groups left and right of
// it, so a run with a window near its start was scanned again once per card found.
//
// The fix changes how the same windows are found, never which: for every input the redacted text
// and the count must be IDENTICAL to the old implementation's. That is proven here against the
// old implementation, kept unchanged in n1_reference.ts, over seeded random inputs at two levels
// (the span finder on runs of groups, and the whole redaction on texts), with guards that the
// inputs really hold cards. A second proof needs no reference: no Luhn-valid window of 13 to 19
// digits on group boundaries is ever left outside the spans (the redaction fails closed).
//
// RD-2 (RD-45, RD-66; D-132, D-133; section 7 "The reference becomes RD-2's rules"): the text and
// count of the whole redaction are now compared with RD-2's reference. The span-finder proofs
// still compare with the old finder. One mark counts once.
//
// No assertion here depends on time; n1_redaction_linear.test.ts counts operations.
import { describe, expect, test } from "vitest";
import {
	findCardSpans,
	type Group,
	redactCardNumbers,
	type Span,
} from "../../../src/domain/safety/redact_card_numbers.js";
import {
	referenceFindCardSpans,
	referenceRd2RedactCardNumbers,
} from "./n1_reference.js";
import {
	groupsOf,
	luhnDigits,
	luhnValid,
	randomRun,
	randomText,
	seeded,
} from "./n1_support.js";

const RUN_CASES = 6_000;
const TEXT_CASES = 4_000;

/** Every Luhn-valid window of 13 to 19 digits that starts and ends on a group, as group indices. */
function cardWindows(run: readonly Group[]): { from: number; to: number }[] {
	const windows: { from: number; to: number }[] = [];
	for (let from = 0; from < run.length; from++) {
		let digits = "";
		for (let to = from; to < run.length; to++) {
			digits += run[to]?.digits ?? "";
			if (digits.length > 19) break;
			if (digits.length >= 13 && luhnValid(digits)) windows.push({ from, to });
		}
	}
	return windows;
}

function overlapsASpan(
	run: readonly Group[],
	window: { from: number; to: number },
	spans: readonly Span[],
): boolean {
	const start = run[window.from]?.start ?? 0;
	const end = run[window.to]?.end ?? 0;
	return spans.some((span) => span.start < end && start < span.end);
}

describe("N1: the span finder gives the old implementation's spans", () => {
	test(`${RUN_CASES} seeded random runs: the same spans in the same order`, () => {
		let withCard = 0;
		let withSeveral = 0;
		for (let seed = 1; seed <= RUN_CASES; seed++) {
			const run = randomRun(seeded(seed));
			const expected = referenceFindCardSpans(run.map((g) => ({ ...g })));
			const actual = findCardSpans(run);
			expect(actual, `seed ${seed}`).toEqual(expected);
			if (expected.length > 0) withCard++;
			if (expected.length > 1) withSeveral++;
		}
		// Guards: the property is not empty.
		expect(withCard).toBeGreaterThan(RUN_CASES / 4);
		expect(withSeveral).toBeGreaterThan(RUN_CASES / 20);
	});

	test("runs where every window is valid (zeros), in every length up to 80 groups", () => {
		for (let length = 0; length <= 80; length++) {
			const run = groupsOf(Array.from({ length }, () => "0"));
			expect(findCardSpans(run), `length ${length}`).toEqual(
				referenceFindCardSpans(run),
			);
		}
	});

	test("the same number said back to back, in pieces of every size", () => {
		const random = seeded(77);
		for (let size = 1; size <= 19; size++) {
			const number = luhnDigits(random, 16);
			const pieces: string[] = [];
			for (let copy = 0; copy < 5; copy++)
				for (let at = 0; at < number.length; at += size)
					pieces.push(number.slice(at, at + size));
			const run = groupsOf(pieces);
			expect(findCardSpans(run), `size ${size}`).toEqual(
				referenceFindCardSpans(run),
			);
		}
	});

	test("an empty run and a run of one group", () => {
		expect(findCardSpans([])).toEqual([]);
		const one = groupsOf(["4111111111111111"]);
		expect(findCardSpans(one)).toEqual([{ start: 0, end: 16 }]);
		expect(findCardSpans(groupsOf(["4111111111111112"]))).toEqual([]);
	});

	test("the run handed in is not changed", () => {
		const run = randomRun(seeded(4242));
		const before = JSON.stringify(run);
		findCardSpans(run);
		expect(JSON.stringify(run)).toBe(before);
	});
});

describe("N1: no card window is left outside the spans (needs no reference)", () => {
	test(`${RUN_CASES} seeded random runs: every Luhn-valid window overlaps a span; spans are in order and apart`, () => {
		let windowsSeen = 0;
		for (let seed = 1; seed <= RUN_CASES; seed++) {
			const run = randomRun(seeded(seed));
			const spans = findCardSpans(run);
			for (const window of cardWindows(run)) {
				windowsSeen++;
				expect(
					overlapsASpan(run, window, spans),
					`seed ${seed}: window ${window.from}..${window.to} left unredacted`,
				).toBe(true);
			}
			for (let i = 1; i < spans.length; i++)
				expect(
					(spans[i - 1]?.end ?? 0) <= (spans[i]?.start ?? 0),
					`seed ${seed}: spans out of order or overlapping`,
				).toBe(true);
		}
		expect(windowsSeen).toBeGreaterThan(RUN_CASES);
	});
});

// RD-45, RD-66: was "the old implementation's text and count"; the reference is RD-2's.
describe("N1: the whole redaction gives RD-2's reference text and count", () => {
	test(`${TEXT_CASES} seeded random texts: identical text and redactions`, () => {
		let redacted = 0;
		let several = 0;
		let untouched = 0;
		for (let seed = 1; seed <= TEXT_CASES; seed++) {
			const text = randomText(seeded(seed));
			// RD-45, RD-66: RD-2's reference.
			const expected = referenceRd2RedactCardNumbers(text);
			expect(redactCardNumbers(text), `seed ${seed}: ${text}`).toEqual(
				expected,
			);
			if (expected.redactions > 0) redacted++;
			if (expected.redactions > 1) several++;
			if (expected.redactions === 0) untouched++;
		}
		// Guards: cards, several per text, and texts with nothing to redact all occur.
		expect(redacted).toBeGreaterThan(TEXT_CASES / 4);
		expect(several).toBeGreaterThan(TEXT_CASES / 20);
		expect(untouched).toBeGreaterThan(TEXT_CASES / 20);
	});

	test("long runs the reference can still do: spaced zeros, spaced random digits, a number repeated", () => {
		const random = seeded(9);
		const zeros = Array.from({ length: 600 }, () => "0").join(" ");
		const digits = Array.from({ length: 600 }, () =>
			String(Math.floor(random() * 10)),
		).join(" ");
		const repeated = Array.from(
			{ length: 40 },
			() => "4111 1111 1111 1111",
		).join(" ");
		// RD-45, RD-66: RD-2's reference.
		for (const text of [zeros, digits, repeated, `${zeros}, ${repeated}`])
			expect(redactCardNumbers(text)).toEqual(
				referenceRd2RedactCardNumbers(text),
			);
	});
});
