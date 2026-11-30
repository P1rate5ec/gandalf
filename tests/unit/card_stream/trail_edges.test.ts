// D10, the review of lane d10-a at bcebd2a (stages/07_review/output/2026-11-29-d10-a-bcebd2a-review.md),
// R-1, R-3, R-4, R-5 and R-7, as the coordinator ruled them (D-118, D-119, D-122):
// - A window that starts at a complete phone's first digit, or right after its 1 / +cc group (spaced
//   or run-together), and is a 13 to 19 digit Luhn number is redacted wherever it ends (inside a
//   spoken group too), on Luhn alone: in one text, across turns, and in the live trail (CardScreen
//   and the provider guard, keypad pushes included). (R-1, R-3)
// - Card words anywhere in the turns the trail holds lift a phone's atomicity. (R-4)
// - A Luhn window that starts before the phone and holds all of it is redacted, as on main. (R-7)
// - The live trail is linear: 64K characters within six times its own time at 16K. (R-5)
// Invariant 6: a card's digits never reach the model or a stored transcript. Each "redacted" case
// below checks that no digit of the card is left in what is kept or sent.
//
// Published test cards and 555 numbers only.
import { describe, expect, test } from "vitest";
import {
	CardScreen,
	detectCrossTurnCard,
	CARD_REDACTION_MARK as MARK,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";
import { passesLuhn } from "../../../src/domain/safety/luhn.js";
import { splitCardAcross } from "../../../src/domain/safety/redact_card_numbers.js";
import { guardCallerCardTexts } from "../../../src/receptionist/provider_card_guard.js";

type Kind = "speech" | "keypad";
type Input = readonly [text: string, kind: Kind];

const speech = (...texts: string[]): Input[] =>
	texts.map((text) => [text, "speech"] as const);

/** Every input through one screen: what is kept of each. */
function screened(inputs: readonly Input[]): string[] {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	inputs.forEach(([text, kind], seq) => {
		const out = screen.push(seq, text, kind);
		kept.set(seq, out.text);
		for (const item of out.burned) kept.set(item.seq, item.text);
	});
	return [...kept.values()];
}

/** Every input as the call history holds it, through the last check before a model request. */
function guarded(inputs: readonly Input[]): string[] {
	return guardCallerCardTexts(
		inputs.map(([text, kind]) => ({
			role: "user" as const,
			text: kind === "keypad" ? `[keypad: caller pressed ${text}]` : text,
		})),
	).map((message) => ("text" in message ? message.text : ""));
}

const digitsLeft = (text: string): string => text.replace(/\D/g, "");

/**
 * No digit of the card is left: every text keeps no digit at all, except a text whose leftover is
 * one of `spare` (digits that are no part of the card, such as the "1" of "+1"). The mark stands
 * where the card was.
 */
function expectNoCardDigits(
	texts: readonly string[],
	spare: readonly string[] = [],
): void {
	expect(texts.join(" ")).toContain(MARK);
	for (const text of texts) {
		const left = digitsLeft(text);
		if (left !== "")
			expect(spare, `digits kept in ${JSON.stringify(text)}`).toContain(left);
	}
}

const PATHS = [
	["CardScreen", screened],
	["the provider guard", guarded],
] as const;

test("the windows below pass Luhn, and the R-7 one only from before the phone (they prove nothing otherwise)", () => {
	for (const card of [
		"4242424242424242", // R-1, R-3, R-4: the card
		"41064165550101", // R-7, one text: 4106 then 416 555 0101
		"10074165550101316", // R-7, turns: 1007, 416 555 0101, then 316
	])
		expect(passesLuhn(card), card).toBe(true);
	// R-7, turns: no window from the phone's first digit, so only one from before it can redact.
	expect(passesLuhn("4165550101316")).toBe(false);
	expect(passesLuhn("10074165550101")).toBe(false);
});

describe("R-1: a card from the phone's first digit that ends inside a spoken group is redacted", () => {
	// 424 242 4242 + 424242 = 4242424242424242; the card ends inside the last group ("42424299").
	const ONE_TEXT = "my number is 424 242 4242 42424299";

	test("one text: redactCardNumbers", () => {
		expectNoCardDigits([redactCardNumbers(ONE_TEXT).text]);
	});

	test.each(PATHS)("one text: %s", (_path, through) => {
		expectNoCardDigits(through(speech(ONE_TEXT)));
	});

	test("two turns: detectCrossTurnCard", () => {
		const out = detectCrossTurnCard("my number is 424 242 4242", "42424299");
		expect(out.redactions).toBe(1);
		expectNoCardDigits([out.previous, out.current]);
	});

	test("two turns: splitCardAcross names the card", () => {
		expect(
			splitCardAcross("my number is 424 242 4242", "42424299")?.digits,
		).toBe("4242424242424242");
	});

	test.each(PATHS)("two turns: %s", (_path, through) => {
		expectNoCardDigits(
			through(speech("my number is 424 242 4242", "42424299")),
		);
	});

	test.each(PATHS)("three turns, spoken: %s", (_path, through) => {
		expectNoCardDigits(
			through(speech("my number is 424 242 4242", "4242", "4299")),
		);
	});

	test.each(PATHS)(
		"three turns, the last two on the keypad: %s",
		(_path, through) => {
			expectNoCardDigits(
				through([
					["my number is 424 242 4242", "speech"],
					["4242", "keypad"],
					["4299", "keypad"],
				]),
			);
		},
	);
});

describe("R-3: the run-together phone gets the start right after its 1 / +cc", () => {
	const PHONES = [
		["+1, run together", "my number is +14242424242"],
		["1, run together", "my number is 14242424242"],
	] as const;
	const EACH = PATHS.flatMap(([path, through]) =>
		PHONES.map(([what, phone]) => [path, what, through, phone] as const),
	);

	test.each(PHONES)("one text, %s: redactCardNumbers", (_what, phone) => {
		expectNoCardDigits([redactCardNumbers(`${phone} 424242`).text], ["1"]);
	});

	test.each(EACH)("one text: %s, %s", (_path, _what, through, phone) => {
		expectNoCardDigits(through(speech(`${phone} 424242`)), ["1"]);
	});

	test.each(PHONES)("two turns, %s: detectCrossTurnCard", (_what, phone) => {
		const out = detectCrossTurnCard(phone, "424242");
		expect(out.redactions).toBe(1);
		expectNoCardDigits([out.previous, out.current], ["1"]);
	});

	test.each(EACH)(
		"two turns, spoken: %s, %s",
		(_path, _what, through, phone) => {
			expectNoCardDigits(through(speech(phone, "424242")), ["1"]);
		},
	);

	test.each(EACH)(
		"two turns, the rest on the keypad: %s, %s",
		(_path, _what, through, phone) => {
			expectNoCardDigits(
				through([
					[phone, "speech"],
					["424242", "keypad"],
				]),
				["1"],
			);
		},
	);
});

describe("R-4: card words said after the phone lift its atomicity in the trail", () => {
	// The card 4242424242424242 starts at the phone's fourth digit: 555 | 4242424 242 424242.
	test.each(PATHS)("three turns, spoken: %s", (_path, through) => {
		expectNoCardDigits(
			through(
				speech("my number is 555 424 2424", "242", "424242 that's my card"),
			),
			["555"],
		);
	});

	test.each(PATHS)(
		"three turns, the middle on the keypad: %s",
		(_path, through) => {
			expectNoCardDigits(
				through([
					["my number is 555 424 2424", "speech"],
					["242", "keypad"],
					["424242 that's my card", "speech"],
				]),
				["555"],
			);
		},
	);

	test.each(PATHS)("two turns: %s", (_path, through) => {
		expectNoCardDigits(
			through(
				speech("my number is 555 424 2424", "242424242 is my card number"),
			),
			["555"],
		);
	});
});

describe("R-7: a Luhn window that starts before the phone and holds all of it is redacted, as on main", () => {
	// Only the trail joins digits across words, so this case has no single-text redactor form: a
	// phone is found only at the start of a run there.
	test.each(PATHS)("one text: %s", (_path, through) => {
		expectNoCardDigits(
			through(speech("my unit is 4106, call me at 416 555 0101")),
		);
	});

	test.each(PATHS)("two turns, spoken: %s", (_path, through) => {
		expectNoCardDigits(
			through(speech("my unit is 1007, call me at 416 555 0101", "316")),
		);
	});

	test.each(PATHS)(
		"two turns, the rest on the keypad: %s",
		(_path, through) => {
			expectNoCardDigits(
				through([
					["my unit is 1007, call me at 416 555 0101", "speech"],
					["316", "keypad"],
				]),
			);
		},
	);
});

describe("R-5: the live trail takes time with the length of the text, not its square", () => {
	// Self-contained: the lane's own time at 64K characters against its time at 16K, interleaved,
	// best of three each, so that a loaded machine slows both alike. Linear is about 4 times; the
	// lane at bcebd2a was 18 to 25 times. Measured on this Mac while writing (best of three, ms):
	//                                      16K   64K  ratio
	//   guard, "call me at 424 242 4242. " lane  96  2030   21   main  8 to 11   69 to 73   about 7 to 10
	//   CardScreen, "phone 4242424242 "    lane  81  2026   25   main  10        59 to 64   about 6
	// Main is not quite linear either (pieceOf's `starts.includes` is quadratic in the groups), so the
	// floor carries main's extra 64K time; main passes with it even with every time 16 times slower.
	// The review's pattern is kept for the guard. Through CardScreen it is timed on a pattern with no
	// tens: the tens screen (redactTensCards, the same on main) is itself quadratic on the review's
	// pattern (main 78 ms at 16K, 1,388 ms at 64K), which would keep this test red whatever the trail does.
	const SMALL = 16_384;
	const LARGE = 65_536;
	const RATIO = 6;
	const FLOOR_MS = 100;
	const ROUNDS = 3;
	const ROOM = 300_000;

	const fill = (unit: string, length: number): string =>
		unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

	function ms(work: () => unknown): number {
		const from = performance.now();
		work();
		return performance.now() - from;
	}

	/** Best of ROUNDS at each length, interleaved. */
	function timed(unit: string, run: (text: string) => unknown) {
		const small = fill(unit, SMALL);
		const large = fill(unit, LARGE);
		run(small);
		run(large); // warm
		let best = {
			small: Number.POSITIVE_INFINITY,
			large: Number.POSITIVE_INFINITY,
		};
		for (let round = 0; round < ROUNDS; round++)
			best = {
				small: Math.min(
					best.small,
					ms(() => run(small)),
				),
				large: Math.min(
					best.large,
					ms(() => run(large)),
				),
			};
		return best;
	}

	test.each([
		[
			"the provider guard",
			"call me at 424 242 4242. ",
			(text: string) => guardCallerCardTexts([{ role: "user", text }]),
		],
		[
			"CardScreen",
			"phone 4242424242 ",
			(text: string) => new CardScreen().push(0, text, "speech"),
		],
	] as const)(
		`%s, %j repeated: 64K characters within ${RATIO} times 16K's time and ${FLOOR_MS} ms`,
		(_path, unit, run) => {
			const took = timed(unit, run);
			expect(took.large).toBeLessThan(RATIO * took.small + FLOOR_MS);
		},
		ROOM,
	);
});
