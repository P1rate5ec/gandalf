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
// D-109 (D10 option A, ruling R4) changes the reference on purpose: a complete phone said with
// phone words closes its run, so a chance card the old code made of the phone and the digits after
// it is no longer redacted. The text-level property is therefore split: (a) a text with no phone
// words gives the old text and count exactly; (b) in a text with phone words every redaction is one
// the old code made, and every one it no longer makes began with a complete phone said with phone
// words (decided here, independently of src/domain/safety/complete_phone.ts) whose remaining digits
// hold no card window left unredacted. The span finder itself is unchanged and still proven equal.
//
// Fix round 1 (review D-1), then D-118 and D-119: the phone is atomic. The model of (b) is now: in a
// run that begins with a complete phone, a window may hold the whole phone, starting at its first
// group (or right after its 1 / +cc group), when it passes Luhn, with no brand-shape test, and it
// may end inside an ASCII digit group; or none of the phone, as any Luhn window after it. Windows
// that start inside the phone or take only part of it are refused. Among the windows allowed, the
// old rule picks: longest first, then earliest, then the same on each side. The model is
// referenceSpansByRuling.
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
	referenceRedactCardNumbers,
	referenceRedactWithFinder,
	referenceRunsAndSpans,
	referenceSpansByRuling,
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

/** Phone words (R4; the words of complete_phone.ts). */
const PHONE_WORDS =
	/\b(?:numbers?|phone|cell(?:phone)?|mobile|call|text|reach|contact)\b/i;

/** One run's spans under the ruling (D-118, D-119): referenceSpansByRuling. */
function spansByRuling(text: string, run: Group[]): Span[] {
	return referenceSpansByRuling(text, run);
}

/**
 * The D-109 property on one text. (a) With no phone words: the old text and count exactly. (b) With
 * phone words: exactly the old implementation run on the runs as ruling R4 cuts them (a complete
 * phone said with phone words is a run of its own; decided here by `phoneGroups`, not by
 * complete_phone.ts). So every redaction is the old span finder's, every old redaction no longer
 * made began with a complete phone, and the digits after that phone are still screened as a run
 * of their own (fail closed: a card said right after the phone is found whole). Returns how many
 * old redactions are no longer made.
 */
function expectAsReference(text: string, label: string): number {
	const expected = referenceRedactCardNumbers(text);
	const actual = redactCardNumbers(text);
	if (!PHONE_WORDS.test(text)) {
		expect(actual, `${label} (no phone words): ${text}`).toEqual(expected);
		return 0;
	}
	expect(actual, `${label} (phone words): ${text}`).toEqual(
		referenceRedactWithFinder(text, spansByRuling),
	);
	const ref = referenceRunsAndSpans(text);
	const cut = ref.runs.flatMap((run) => spansByRuling(ref.text, run));
	return ref.spans.filter(
		(old) => !cut.some((now) => now.start === old.start && now.end === old.end),
	).length;
}

const PHONE_LEADS = [
	" call me on ",
	"my number is ",
	"text me at +",
	"my cell is ",
];

describe("N1: the whole redaction gives the old implementation's text and count", () => {
	test(`${TEXT_CASES} seeded random texts: (a) no phone words, identical text and redactions; (b) phone words, only a complete phone is no longer redacted`, () => {
		let redacted = 0;
		let several = 0;
		let untouched = 0;
		let withPhoneWords = 0;
		let dropped = 0;
		for (let seed = 1; seed <= TEXT_CASES; seed++) {
			const text = randomText(seeded(seed));
			const expected = referenceRedactCardNumbers(text);
			if (expected.redactions > 0) redacted++;
			if (expected.redactions > 1) several++;
			if (expected.redactions === 0) untouched++;
			if (PHONE_WORDS.test(text)) withPhoneWords++;
			dropped += expectAsReference(text, `seed ${seed}`);
		}
		// Guards: cards, several per text, texts with nothing to redact, texts with phone words, and
		// a phone that is no longer redacted all occur.
		expect(redacted).toBeGreaterThan(TEXT_CASES / 4);
		expect(several).toBeGreaterThan(TEXT_CASES / 20);
		expect(untouched).toBeGreaterThan(TEXT_CASES / 20);
		expect(withPhoneWords).toBeGreaterThan(TEXT_CASES / 20);
		expect(dropped).toBeGreaterThan(0);
	});

	test(`${TEXT_CASES} seeded random texts led by phone words: (b) holds`, () => {
		// The random texts begin with a card's digits in up to five pieces 40% of the time: led by
		// phone words, these try the rule on a card's shapes (one group of 13 to 19, 4-4-4-4, ...).
		let redacted = 0;
		let dropped = 0;
		for (let seed = 1; seed <= TEXT_CASES; seed++) {
			const text = `${PHONE_LEADS[seed % PHONE_LEADS.length]}${randomText(seeded(100_000 + seed))}`;
			if (referenceRedactCardNumbers(text).redactions > 0) redacted++;
			dropped += expectAsReference(text, `led seed ${seed}`);
		}
		expect(redacted).toBeGreaterThan(TEXT_CASES / 4);
		expect(dropped).toBeGreaterThan(0);
	});

	test.each([
		["a 13-digit card in one group", "call me on 4222222222222", 0],
		// A card cut after a group a phone never has (13 digits, then 3): cutting there would keep it.
		["a card as 13 and 3", "call me on 4111111111111 111", 0],
		["a card as 4-4 and 4-4", "my number is 4111 1111, 1111 1111", 0],
		["a 16-digit card in one group", "my number is 4111111111111111", 0],
		["four groups of four", "my number is 4111 1111 1111 1111", 0],
		["an Amex in 4-6-5", "my number is 3782 822463 10005", 0],
		["4-4-2 then the rest", "my number is 4111 1111 11 11 1111", 0],
		["E.164 led, a 16-digit group", "text me at +4111111111111111", 0],
		// 4165550101742 is card-shaped from the phone's first digit: redacted as before.
		["a phone, then an address number", "call me at 416 555 0101, 742 Elm", 0],
		// D-119: 416555010390210 passes Luhn and is not card-shaped, so it is redacted as the old
		// finder redacts it. Nothing is dropped.
		["a phone, then a ZIP", "my number is 416 555 0103, 90210", 0],
		// D-119: the 18-digit Luhn window from the phone is longer than the card, and is redacted
		// as the old finder redacts it.
		["a phone, then a card", "call me at 416 555 0108 4111 1111 1111 1111", 0],
	])("directed: %s", (_what, text, drops) => {
		expect(expectAsReference(text, "directed")).toBe(drops);
	});

	test("long runs the old implementation can still do: spaced zeros, spaced random digits, a number repeated", () => {
		const random = seeded(9);
		const zeros = Array.from({ length: 600 }, () => "0").join(" ");
		const digits = Array.from({ length: 600 }, () =>
			String(Math.floor(random() * 10)),
		).join(" ");
		const repeated = Array.from(
			{ length: 40 },
			() => "4111 1111 1111 1111",
		).join(" ");
		for (const text of [zeros, digits, repeated, `${zeros}, ${repeated}`])
			expect(redactCardNumbers(text)).toEqual(referenceRedactCardNumbers(text));
	});
});
