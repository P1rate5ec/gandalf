// D-109 fix round 1 (security review of lane d10-a at 39adbad, finding D-1; coordinator's ruling):
// a complete phone is atomic. A card window may hold the whole phone, starting at its first digit
// (or right after its 1 / +cc group), or none of it. A window of 13 to 19 digits that starts there
// and that main redacts (card-shaped, Luhn) is redacted, in one text, across two turns and in the
// live trail (three turns included). A card whose first ten digits look like a North American
// phone is therefore caught again, exactly as main catches it: every expected output below is
// main's own output (4d0e7a0) for the same input, measured while writing these tests, except where
// main leaves a card's remainder beside the mark: D-126 (fail closed) masks any digit run the
// masked window touches or that continues it, so no digit is left there (the D-118 block below).
//
// Also here: D-2 (the screen is linear again: 200K characters within a bound set from main's time)
// and the mutant kills M4 (a "phone" of 11 or more digits in one group) and M6b (the trail ignores
// card talk already live).
//
// Published test cards and 555 numbers only.
import { describe, expect, test } from "vitest";
import { isCardShaped } from "../../../src/domain/safety/card_brands.js";
import {
	CardScreen,
	detectCrossTurnCard,
	CARD_REDACTION_MARK as MARK,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";
import { guardCallerCardTexts } from "../../../src/receptionist/provider_card_guard.js";

type Input = readonly [text: string, kind: "speech" | "keypad"];

/** Every input through one screen: what is kept of each, and the cards named. */
function screened(inputs: readonly Input[]) {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	const cards: string[] = [];
	inputs.forEach(([text, kind], seq) => {
		const out = screen.push(seq, text, kind);
		kept.set(seq, out.text);
		for (const item of out.burned) kept.set(item.seq, item.text);
		cards.push(...out.cards);
	});
	return { kept: [...kept.values()], cards };
}

const speech = (...texts: string[]): Input[] =>
	texts.map((text) => [text, "speech"] as const);

test("the cards below are card-shaped and pass Luhn (they prove nothing otherwise)", () => {
	for (const card of [
		"4242424242424242",
		"5555555555554444",
		"378282246310005",
		"4012888888881881",
		"5105105105105100",
		"3056930009020004",
		"3566002020360505",
		"4222222222222",
	])
		expect(isCardShaped(card), card).toBe(true);
});

describe("D-1, one text: a card whose first ten digits look like a phone is redacted as main redacts it", () => {
	test.each([
		["spaced", "my number is 424 242 4242 424242", `my number is ${MARK}`],
		["dashed", "my number is 424-242-4242-424242", `my number is ${MARK}`],
		["dotted", "my number is 424.242.4242.424242", `my number is ${MARK}`],
		[
			"ten digits joined, then six",
			"my number is 4242424242 424242",
			`my number is ${MARK}`,
		],
		[
			"a Mastercard",
			"the number is 555 555 5555 554444",
			`the number is ${MARK}`,
		],
		["an Amex", "call me at 378 282 2463 10005", `call me at ${MARK}`],
		[
			"another Visa",
			"my number is 401 288 8888 881881",
			`my number is ${MARK}`,
		],
		[
			"another Mastercard",
			"my number is 510 510 5105 105100",
			`my number is ${MARK}`,
		],
		["a Diners", "my number is 305 693 0009 020004", `my number is ${MARK}`],
		["a JCB", "my number is 356 600 2020 360505", `my number is ${MARK}`],
		[
			"a 13-digit Visa",
			"my number is 422 222 2222 222",
			`my number is ${MARK}`,
		],
		[
			"after +1",
			"my number is +1 424 242 4242 424242",
			`my number is +1 ${MARK}`,
		],
		["after 1", "my number is 1 424 242 4242 424242", `my number is 1 ${MARK}`],
		[
			"the rest in digit words",
			"my number is 424 242 4242 four two four two four two",
			`my number is ${MARK}`,
		],
		[
			"full-width digits",
			"my number is ４２４ ２４２ ４２４２ ４２４２４２",
			`my number is ${MARK}`,
		],
		["call me at", "call me at 424 242 4242 424242", `call me at ${MARK}`],
		["my cell is", "my cell is 424 242 4242 424242", `my cell is ${MARK}`],
		["text me at", "text me at 424 242 4242 424242", `text me at ${MARK}`],
		["phone:", "phone: 424 242 4242 424242", `phone: ${MARK}`],
		[
			"with an expiry",
			"my number is 424 242 4242 424242 exp 12/27",
			`my number is ${MARK} exp 12/27`,
		],
	])("%s", (_what, text, expected) => {
		expect(redactCardNumbers(text)).toEqual({ text: expected, redactions: 1 });
	});
});

describe("D-1, across turns: the phone's turn and the next are one card, as on main", () => {
	test("detectCrossTurnCard", () => {
		expect(detectCrossTurnCard("my number is 424 242 4242", "424242")).toEqual({
			previous: `my number is ${MARK}`,
			current: MARK,
			redactions: 1,
		});
	});

	test("CardScreen, two turns", () => {
		expect(screened(speech("my number is 424 242 4242", "424242"))).toEqual({
			kept: [`my number is ${MARK}`, MARK],
			cards: ["4242424242424242"],
		});
	});

	test("CardScreen, three turns", () => {
		expect(screened(speech("my number is 424 242 4242", "424", "242"))).toEqual(
			{
				kept: [`my number is ${MARK}`, MARK, MARK],
				cards: ["4242424242424242"],
			},
		);
	});

	test("guardCallerCardTexts, the last check before a model request", () => {
		const sent = guardCallerCardTexts([
			{ role: "user", text: "my number is 424 242 4242" },
			{ role: "user", text: "424242" },
		]);
		expect(
			sent.map((message) => ("text" in message ? message.text : "")),
		).toEqual([`my number is ${MARK}`, MARK]);
	});

	test("guardCallerCardTexts, three turns", () => {
		const sent = guardCallerCardTexts(
			["my number is 424 242 4242", "4242", "42"].map((text) => ({
				role: "user" as const,
				text,
			})),
		);
		expect(
			sent.map((message) => ("text" in message ? message.text : "")),
		).toEqual([`my number is ${MARK}`, MARK, MARK]);
	});
});

describe("M4: a run of eleven or twelve digits is no phone", () => {
	test.each([
		[
			"eleven digits, then five",
			["my number is 42424242424", "42424"],
			[`my number is ${MARK}`, MARK],
			[],
		],
		[
			"twelve digits, then four",
			["my number is 424242424242", "4242"],
			[`my number is ${MARK}`, MARK],
			["4242424242424242"],
		],
	])("%s: redacted as on main", (_what, inputs, kept, cards) => {
		expect(screened(speech(...inputs))).toEqual({ kept, cards });
	});
});

describe("M6b: card talk already live keeps a phone-shaped continuation in the card", () => {
	test("'my card starts with 4242 42', then 'the numbers are 424 242 4242': one card, as on main", () => {
		expect(
			screened(
				speech("my card starts with 4242 42", "the numbers are 424 242 4242"),
			),
		).toEqual({
			kept: [`my card starts with ${MARK}`, `the numbers are ${MARK}`],
			cards: ["4242424242424242"],
		});
	});
});

describe("D-118: a Luhn window from the phone may end inside a spoken group", () => {
	// 424242424242424299: the 14- and 15-digit prefixes pass Luhn, and the 16-digit prefix is the
	// Visa test number (Luhn, card-shaped). 16 is the longest, so it is the window. The last two
	// digits of the glued group continue it, so they go too (D-126: no digit is left beside the
	// mark; main leaves "99").
	test.each([
		["one group", "my number is 424 242 4242 42424299", `my number is ${MARK}`],
		[
			"after 1",
			"my number is 1 424 242 4242 42424299",
			`my number is 1 ${MARK}`,
		],
		[
			"after +1",
			"my number is +1 424 242 4242 42424299",
			`my number is +1 ${MARK}`,
		],
	])("one text, %s", (_what, text, expected) => {
		expect(redactCardNumbers(text)).toEqual({ text: expected, redactions: 1 });
	});

	test.each([
		["the card's end glued on", "my number is 424 242 4242", "42424299"],
		["after 1", "my number is 1 424 242 4242", "42424299"],
		["after +1", "my number is +1 424 242 4242", "42424299"],
	])("detectCrossTurnCard, %s", (_what, previous, current) => {
		const lead = previous.startsWith("my number is +1")
			? "my number is +1 "
			: previous.startsWith("my number is 1 ")
				? "my number is 1 "
				: "my number is ";
		expect(detectCrossTurnCard(previous, current)).toEqual({
			previous: `${lead}${MARK}`,
			current: MARK,
			redactions: 1,
		});
	});

	test.each([
		["the card's end glued on", "my number is 424 242 4242", "my number is "],
		["after 1", "my number is 1 424 242 4242", "my number is 1 "],
		["after +1", "my number is +1 424 242 4242", "my number is +1 "],
	])("CardScreen, %s", (_what, first, lead) => {
		expect(screened(speech(first, "42424299"))).toEqual({
			kept: [`${lead}${MARK}`, MARK],
			cards: ["4242424242424242"],
		});
	});

	test("one text: a phone, then a card whose last group is glued to two digits", () => {
		// 4165550123 + 424242424242424299: no 13–19 digit prefix from the phone passes Luhn.
		// 424242424242424299: 14 and 15 pass Luhn, 16 is the card. The card is the window; its
		// glued "99" continues it and goes too (D-126). The phone before the mark is kept.
		const text = "my number is 416 555 0123 4242 4242 4242 424299";
		expect(redactCardNumbers(text)).toEqual({
			text: `my number is 416 555 0123 ${MARK}`,
			redactions: 1,
		});
	});

	test("across turns: the phone in one turn, the card's last group glued to two digits", () => {
		expect(
			detectCrossTurnCard("my number is 416 555 0123 4242 4242 4242", "424299"),
		).toEqual({
			previous: `my number is 416 555 0123 ${MARK}`,
			current: MARK,
			redactions: 1,
		});
	});
});

describe("D-2: the screen takes time with the length of the text, not its square", () => {
	// Measured on this Mac while writing (best of two): main redacts "1x" x 100,000 (200,000
	// characters) in 31 to 45 ms; the lane at 39adbad took 8.9 s. The bound is about 20 times main.
	const BOUND_MS = 1_000;

	test(`200,000 characters ("1x" repeated) within ${BOUND_MS} ms`, () => {
		const text = "1x".repeat(100_000);
		redactCardNumbers("1x".repeat(1_000)); // warm
		const started = performance.now();
		const out = redactCardNumbers(text);
		const took = performance.now() - started;
		expect(out.text).toBe(text);
		expect(took).toBeLessThan(BOUND_MS);
	});
});
