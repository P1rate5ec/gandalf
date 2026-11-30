import { describe, expect, test } from "vitest";
import {
	CardScreen,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";
import { guardCallerCardTexts } from "../../../src/receptionist/provider_card_guard.js";
import {
	booked,
	lines,
	type Over,
	saved,
	sentText,
	THU_10,
} from "../call_note/records_support.js";

/*
 * RD2-Q7: items of the fresh review of RD-2 (2026-11-30-rd2-review.md, be54a70) that need no
 * ruling: findings 4, 7 and 8, and its two surviving mutants (M6, M9). Finding 9 is in
 * tests/integration/http/fresh_review_note_page.test.ts. Phones are 555-01xx; cards are
 * published test numbers.
 */

const MARK = "[card number removed]";

/** What the live trail keeps of each speech turn. */
function trail(turns: readonly string[]): string[] {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	turns.forEach((text, seq) => {
		const out = screen.push(seq, text, "speech");
		kept.set(seq, out.text);
		for (const earlier of out.burned) kept.set(earlier.seq, earlier.text);
	});
	return [...kept.values()];
}
const guarded = (turns: readonly string[]): string[] =>
	guardCallerCardTexts(
		turns.map((text) => ({ role: "user" as const, text })),
	).map((message) => ("text" in message ? message.text : ""));

/** CPU time of this process, not the clock: a loaded machine does not fail it. */
function cpuMs(work: () => void): number {
	const from = process.cpuUsage();
	work();
	const used = process.cpuUsage(from);
	return (used.user + used.system) / 1000;
}

/*
 * Finding 4, spec L: "TR and G on 64K characters: at most 3x main's time"; "T1 on 200,000
 * characters: at most 3x main and at most 1 s". Main (da2d1c7) was measured once, best of 5 CPU,
 * on a machine at load 90 to 110; the limits below are three times those figures, never under
 * 1 s, so a quicker or slower machine does not decide them:
 *   CardScreen.push, "0 " x 32,000: main 404 ms (the build then: 8,761 ms)
 *   CardScreen.push, "4 dash 2 dash " to 64K: main 43 ms (the build then: 1,391 ms)
 *   CardScreen.push, RD-93's text: main 921 ms (the build then: 1,072 ms)
 *   provider guard, RD-93's text: main 70 ms (the build then: 191 ms)
 */
describe("spec L: the live trail's CPU time on 64K characters", () => {
	const push = (text: string) => () => {
		new CardScreen().push(0, text, "speech");
	};
	const RD93 = "call me at 424 242 4242. ".repeat(2_600);

	test("RD2-R4a: 32,000 spaced zeros through CardScreen.push in under 1.3 s", () => {
		expect(cpuMs(push("0 ".repeat(32_000)))).toBeLessThan(1_300);
	}, 120_000);

	test("RD2-R4b: '4 dash 2 dash ' to 64,000 characters in under 1 s", () => {
		const text = "4 dash 2 dash ".repeat(4_572).slice(0, 64_000);
		expect(cpuMs(push(text))).toBeLessThan(1_000);
	}, 120_000);

	test("guard: RD-93's text through CardScreen.push in under 2.8 s", () => {
		expect(cpuMs(push(RD93))).toBeLessThan(2_800);
	}, 120_000);

	test("guard: RD-93's text through the provider guard in under 1 s", () => {
		expect(
			cpuMs(() => {
				guardCallerCardTexts([{ role: "user", text: RD93 }]);
			}),
		).toBeLessThan(1_000);
	}, 120_000);

	test.each([
		["5,000 spaced zeros", "0 ".repeat(5_000)],
		["'1x' x 100,000", "1x".repeat(100_000)],
	])(
		"guard: one text, %s, in under 1 s",
		(_label, text) => {
			expect(
				cpuMs(() => {
					redactCardNumbers(text);
				}),
			).toBeLessThan(1_000);
		},
		120_000,
	);
});

/*
 * Finding 7. The spec's normaliser strips zero-width and soft-hyphen characters and reads digit
 * words; "_" is on its separator list. A card said in words joined that way must not be kept.
 */
describe("finding 7: digit words joined by a stripped character or '_'", () => {
	const WORDS = [
		"four one one one",
		"one one one one",
		"one one one one",
		"one one one one",
	];
	const joined = (by: string) => `my card is ${WORDS.join(by)}`;
	/** Digit words left in a text; the card is sixteen of them. */
	const wordsLeft = (text: string): number =>
		(text.match(/zero|one|two|three|four|five|six|seven|eight|nine/g) ?? [])
			.length;

	test.each([
		["a zero-width space", "​"],
		["a soft hyphen", "­"],
		["an underscore", "_"],
	])(
		"RD2-R7: joined by %s, the card goes (one text, trail, guard)",
		(_l, by) => {
			const text = joined(by);
			for (const [path, out] of [
				["one text", redactCardNumbers(text).text],
				["trail", trail([text])[0] ?? ""],
				["guard", guarded([text])[0] ?? ""],
			] as const) {
				expect(out, path).toContain(MARK);
				expect(wordsLeft(out), `${path}: ${out}`).toBeLessThan(4);
			}
		},
	);

	test("guard: the same words with spaces are one mark", () => {
		expect(redactCardNumbers(joined(" ")).text).toBe(`my card is ${MARK}`);
	});
});

/*
 * Finding 8 (R2-2: every surface the owner sees together is one screening). The sent text is cut
 * to fit; screening only what is left shows a field the page hides, so page and text read
 * together give 4242 416 555 0123 09, a Luhn number.
 */
describe("finding 8: the cut sent text hides what the page hides", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: "Lee 4242", phone: "+14165550123 ext 09" })],
		visits: Array.from({ length: 16 }, (_, i) =>
			booked(new Date(THU_10.getTime() + i * 86_400_000), `a${i}`),
		),
	};

	test("RD2-R8: the page hides the name 'Lee 4242'; the sent text does not show it", () => {
		expect(lines(over)).toContain("A name was given (not shown).");
		const sent = sentText(over);
		/* The cut really dropped the call-back line: that is the case in point. */
		expect(sent).not.toContain("416 555 0123");
		expect(sent).not.toContain("4242");
	});
});

/* The two mutants that survived the review. */
describe("guards: a 2-digit aside, and a window right after a lead-in", () => {
	/* M6: asides of only one digit would start a new run here and keep both halves. */
	test("guard: '4111 1111' -> 'I have 12 decks' -> '1111 1111'", () => {
		const turns = ["4111 1111", "I have 12 decks", "1111 1111"];
		const expected = [MARK, "I have 12 decks", MARK];
		expect(trail(turns)).toEqual(expected);
		expect(guarded(turns)).toEqual(expected);
	});

	/*
	 * M9: the only Luhn window starts right after the "1" of a glued 11-digit phone
	 * (9055550101 104) and has no card's shape.
	 */
	test("guard: 'ref 19055550101 104'", () => {
		expect(redactCardNumbers("ref 19055550101 104").text).toBe(`ref ${MARK}`);
	});
});
