// D-109 (D10 option A, second unit): a complete phone number is not mixed with other digits.
// A complete phone (ten digits, eleven from 1, or "+" and a country code) said with phone words
// ("my number is", "call me at", "phone", "cell", "text me at") closes its group: the digits
// after it (an address number, a ZIP, an amount, an extension, a card) are never joined to it into
// a 13 to 19 digit window. So the phone survives a chance Luhn match, and a card said right after
// the phone is caught whole. Digits said with "my number is" that have no complete phone's shape
// (a card) are still caught; so is anything said with card words.
//
// Each "chance card" below is checked first: the phone and the digits after it, joined, are
// 13 to 19 digits and pass Luhn (some also have a card brand's shape, so the phone would be
// withdrawn as a card's). Without that check the test would prove nothing.
//
// Fix round 1 (review D-1, coordinator's ruling): a complete phone is atomic. A window that starts
// at the phone's first digit (or right after its 1 / +cc group) and that main redacts as a card
// (card-shaped, Luhn) is redacted, phone and all, exactly as main does; a window that starts inside
// the phone, or is no card's shape, still never takes it. The cases whose window from the phone's
// first digit is card-shaped moved from "kept" to "redacted as main" (expected outputs are main's).
//
// Layers: redactCardNumbers (one text: inbound texts and each caller turn), detectCrossTurnCard
// (two turns), CardScreen (every input of a call). Guards (green today) say "guard:".
// Made-up numbers only: 555 phone numbers, published test cards.
import { describe, expect, test } from "vitest";
import { isCardShaped } from "../../../src/domain/safety/card_brands.js";
import {
	CardScreen,
	detectCrossTurnCard,
	isMadeOfCard,
	CARD_REDACTION_MARK as MARK,
	passesLuhn,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";

type Input = readonly [text: string, kind: "speech" | "keypad"];

/** The digits of a text, in order. */
const digitsOf = (text: string) => text.replace(/\D/g, "");

/** The precondition every chance-card case rests on. */
function expectChanceCard(joined: string, shaped?: boolean) {
	expect(joined.length).toBeGreaterThanOrEqual(13);
	expect(joined.length).toBeLessThanOrEqual(19);
	expect(passesLuhn(joined)).toBe(true);
	if (shaped !== undefined) expect(isCardShaped(joined)).toBe(shaped);
}

/** Every input of a call through one screen; what is kept of each, and what was taken. */
function screened(inputs: readonly Input[]) {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	const cards: string[] = [];
	const burnedDigits: string[] = [];
	const rewritten = new Set<number>();
	inputs.forEach(([text, kind], seq) => {
		const out = screen.push(seq, text, kind);
		kept.set(seq, out.text);
		for (const item of out.burned) {
			kept.set(item.seq, item.text);
			rewritten.add(item.seq);
		}
		cards.push(...out.cards);
		burnedDigits.push(...out.burned_digits);
	});
	return { kept, cards, burnedDigits, rewritten };
}

describe("one text: a complete phone with phone words is not joined to the digits after it", () => {
	test.each([
		["a ZIP", "my number is 416 555 0103, 90210", "416555010390210", false],
		[
			"a ZIP after another area code",
			"phone 212 555 0106, 10001",
			"212555010610001",
			false,
		],
		[
			"an amount",
			"call me at 416 555 0107, 2500 for the deck",
			"41655501072500",
			false,
		],
		[
			"an amount joined by and",
			"my number is 416 555 0107 and 2500 is my budget",
			"41655501072500",
			false,
		],
		[
			"an address number after a 604 number",
			"call me at 604 555 0103, 1200 Main Street",
			"60455501031200",
			false,
		],
		[
			"an address number after a cell number",
			"my cell is 416 555 0102, 1200 Main Street",
			"41655501021200",
			false,
		],
	])("%s: the text is kept whole", (_what, text, joined, shaped) => {
		expectChanceCard(joined, shaped);
		expect(digitsOf(text)).toBe(joined);
		expect(redactCardNumbers(text)).toEqual({ text, redactions: 0 });
	});

	test.each([
		[
			"an address number (13 digits, a Visa's shape)",
			"my number is 416 555 0101, 742 Evergreen Terrace",
			"4165550101742",
			`my number is ${MARK} Evergreen Terrace`,
		],
		[
			"an extension after a comma (13, a Visa's shape)",
			"call me at 416-555-0104, 456",
			"4165550104456",
			`call me at ${MARK}`,
		],
		[
			"an extension with no comma",
			"my phone is 416 555 0104 456",
			"4165550104456",
			`my phone is ${MARK}`,
		],
		[
			"the phone as one run of ten digits",
			"text me at 4165550101, 742 Evergreen Terrace",
			"4165550101742",
			`text me at ${MARK} Evergreen Terrace`,
		],
		[
			"E.164 with a country code, spaced (15 from the 1, a UATP card's shape)",
			"my number is +1 416 555 0101, 1200 Main Street",
			"141655501011200",
			`my number is +${MARK} Main Street`,
		],
		[
			"E.164 with a country code, run together",
			"my number is +14165550101, 1200 Main Street",
			"141655501011200",
			`my number is +${MARK} Main Street`,
		],
	])(
		"%s: the window from the phone's first digit is card-shaped, so it is redacted as main redacts it",
		(_what, text, joined, expected) => {
			expectChanceCard(joined, true);
			expect(digitsOf(text)).toBe(joined);
			expect(redactCardNumbers(text)).toEqual({
				text: expected,
				redactions: 1,
			});
		},
	);

	test("guard: without phone words the same digits are still redacted (fail closed)", () => {
		const text = "416 555 0101, 742 Evergreen Terrace";
		expectChanceCard(digitsOf(text), true);
		expect(redactCardNumbers(text).text).toBe(`${MARK} Evergreen Terrace`);
	});

	test("guard: with card words in the clause the same digits are still redacted", () => {
		// "my card number is" holds "number is"; card words win (spec 3.3, class order).
		const text = "my card number is 416 555 0101 742";
		expectChanceCard(digitsOf(text), true);
		expect(redactCardNumbers(text).text).toBe(`my card number is ${MARK}`);
	});
});

describe("one text: a card said right after a complete phone is caught whole, and the phone kept", () => {
	test.each([
		// Today the phone and the card's first groups make a longer Luhn window, which wins: the
		// card's last eight or four digits are stored, and the phone is lost. `window` is that run.
		["416 555 0108", "4111 1111 1111 1111", "416555010841111111"],
		["416 555 0104", "4111 1111 1111 1111", "5550104411111111111"],
		["416 555 0106", "4242 4242 4242 4242", "416555010642424242"],
	])("call me at %s, then %s", (phone, card, window) => {
		expectChanceCard(window);
		expect(digitsOf(`${phone} ${card}`)).toContain(window);
		expect(passesLuhn(digitsOf(card))).toBe(true);
		const text = `call me at ${phone} ${card}`;
		expect(redactCardNumbers(text)).toEqual({
			text: `call me at ${phone} ${MARK}`,
			redactions: 1,
		});
	});

	test("guard: a card after a phone that makes no longer window", () => {
		expect(
			redactCardNumbers("call me at 416 555 0123 4111 1111 1111 1111"),
		).toEqual({ text: `call me at 416 555 0123 ${MARK}`, redactions: 1 });
	});

	test("guard: a phone, then a card named as one", () => {
		expect(
			redactCardNumbers(
				"my number is 416 555 0101, my card is 4111 1111 1111 1111",
			).text,
		).toBe(`my number is 416 555 0101, my card is ${MARK}`);
	});
});

describe("one text: a card said with 'my number is' has no complete phone's shape and is caught", () => {
	test.each([
		["four groups of four", "my number is ", "4111 1111 1111 1111"],
		["run together", "my number is ", "4242424242424242"],
		// The first two groups are ten digits that look like a NANP number (378 282 2463): a rule
		// that closes any ten digits at a group boundary would keep the Amex's last five.
		["an Amex in 4-6-5", "my number is ", "3782 822463 10005"],
		[
			"digit words",
			"my number is ",
			"four one one one one one one one one one one one one one one one",
		],
		["after call me at", "call me at ", "4111 1111 1111 1111"],
	])("guard: %s", (_what, lead, card) => {
		expect(redactCardNumbers(`${lead}${card}`)).toEqual({
			text: `${lead}${MARK}`,
			redactions: 1,
		});
	});
});

describe("two turns: a complete phone with phone words is not joined to the next turn's digits", () => {
	test("an address number whose window from the phone's first digit is card-shaped: both turns redacted, as main", () => {
		expectChanceCard("4165550101742", true);
		expect(
			detectCrossTurnCard("my number is 416 555 0101", "742 Evergreen Terrace"),
		).toEqual({
			previous: `my number is ${MARK}`,
			current: `${MARK} Evergreen Terrace`,
			redactions: 1,
		});
	});

	test.each([
		["a ZIP", "call me at 212 555 0106", "10001", false],
		["an amount", "my number is 416 555 0107", "2500", false],
	])("%s: both turns unchanged", (_what, previous, current, shaped) => {
		expectChanceCard(digitsOf(previous + current), shaped);
		expect(detectCrossTurnCard(previous, current)).toEqual({
			previous,
			current,
			redactions: 0,
		});
	});

	test("guard: ten digits that are a card's first part, not a phone's shape, still join", () => {
		const out = detectCrossTurnCard("my number is 4111 1111 11", "11 1111");
		expect(out.redactions).toBe(1);
		expect(out.previous).toBe(`my number is ${MARK}`);
		expect(out.current).toBe(MARK);
	});
});

describe("a call (CardScreen): a closed phone is never reopened by later digits", () => {
	test.each([
		[
			"a ZIP said next",
			[
				["my number is 416 555 0103", "speech"],
				["90210", "speech"],
			],
			false,
		],
		[
			"an address number said next",
			[
				["my number is 416 555 0102", "speech"],
				["1200 Main Street", "speech"],
			],
			false,
		],
		[
			"an amount said next",
			[
				["my number is 416 555 0107", "speech"],
				["2500", "speech"],
			],
			false,
		],
	] as const)(
		"%s: nothing is redacted, withdrawn or asked again",
		(_what, inputs, shaped) => {
			expectChanceCard(inputs.map(([text]) => digitsOf(text)).join(""), shaped);
			const out = screened(inputs);
			inputs.forEach(([text], seq) => {
				expect(out.kept.get(seq)).toBe(text);
			});
			expect(out.cards).toEqual([]);
			expect(out.burnedDigits).toEqual([]);
		},
	);

	test.each([
		[
			"an address said next",
			[
				["my number is 416 555 0101", "speech"],
				["742 Evergreen Terrace", "speech"],
			],
			"4165550101742",
			[`my number is ${MARK}`, `${MARK} Evergreen Terrace`],
		],
		[
			"a short answer said next",
			[
				["my number is 416 555 0101", "speech"],
				["742", "speech"],
			],
			"4165550101742",
			[`my number is ${MARK}`, MARK],
		],
		[
			"an extension keyed next",
			[
				["call me at 416 555 0104", "speech"],
				["456#", "keypad"],
			],
			"4165550104456",
			[`call me at ${MARK}`, `${MARK}#`],
		],
		[
			"E.164, then an address",
			[
				["my number is +1 416 555 0101", "speech"],
				["1200 Main Street", "speech"],
			],
			"141655501011200",
			[`my number is +${MARK}`, `${MARK} Main Street`],
		],
	] as const)(
		"%s: the window from the phone's first digit is card-shaped, so both are redacted as on main",
		(_what, inputs, card, kept) => {
			expectChanceCard(card, true);
			const out = screened(inputs);
			expect([...out.kept.values()]).toEqual(kept);
			expect(out.cards).toEqual([card]);
		},
	);

	test("an extension in the same sentence, after a word: nothing is redacted", () => {
		const text = "call me at 416 555 0123 extension 1007";
		expectChanceCard(digitsOf(text), false);
		const out = screened([[text, "speech"]]);
		expect(out.kept.get(0)).toBe(text);
		expect(out.burnedDigits).toEqual([]);
	});

	test("a card in two keyed halves after the phone: the phone and the first half make a card-shaped window from the phone's first digit, so both are redacted as on main", () => {
		// main names 4165550106424242 a card here and redacts the phone's input and the first half;
		// it keeps the second half (CD-2 (c)), which this test does not pin either way.
		expect(isCardShaped("4165550106424242")).toBe(true);
		const out = screened([
			["my number is 416 555 0106", "speech"],
			["42424242#", "keypad"],
			["42424242#", "keypad"],
		]);
		expect(out.kept.get(0)).toBe(`my number is ${MARK}`);
		expect(out.kept.get(1)).toBe(`${MARK}#`);
	});

	test.each([["spoken", "4242 4242", "4242 4242", "speech"]] as const)(
		"a card in two %s halves after the phone is caught whole; the phone is kept",
		(_how, first, second, kind) => {
			// 416 555 0106 and the card's first half pass Luhn together (18 digits): today the phone
			// is burned with the first half, and the second half is stored.
			expectChanceCard("416555010642424242");
			const card = "4242424242424242";
			const out = screened([
				["my number is 416 555 0106", "speech"],
				[first, kind],
				[second, kind],
			]);
			expect(out.kept.get(0)).toBe("my number is 416 555 0106");
			expect(out.rewritten.has(0)).toBe(false);
			expect(isMadeOfCard(card, out.cards)).toBe(true);
			expect(isMadeOfCard("4165550106", out.cards)).toBe(false);
			expect(digitsOf(out.kept.get(1) ?? "")).toBe("");
			expect(digitsOf(out.kept.get(2) ?? "")).toBe("");
		},
	);

	test("a card in one sentence after the phone: all of it is removed, the phone kept", () => {
		const out = screened([
			["call me at 416 555 0108 4111 1111 1111 1111", "speech"],
		]);
		expect(out.kept.get(0)).toBe(`call me at 416 555 0108 ${MARK}`);
		expect(out.cards).toEqual(["4111111111111111"]);
	});

	test("guard: a whole card said after the phone is caught and the phone kept", () => {
		const out = screened([
			["my number is 416 555 0101", "speech"],
			["4111 1111 1111 1111", "speech"],
		]);
		expect(out.kept.get(0)).toBe("my number is 416 555 0101");
		expect(out.kept.get(1)).toBe(MARK);
		expect(out.cards).toEqual(["4111111111111111"]);
	});

	test.each([
		["eight and eight", "my number is 4111 1111", "1111 1111"],
		["ten and six", "my number is 4111 1111 11", "11 1111"],
	])(
		"guard: a card in two halves after 'my number is' (%s) is caught",
		(_what, first, second) => {
			const out = screened([
				[first, "speech"],
				[second, "speech"],
			]);
			expect(out.cards).toEqual(["4111111111111111"]);
			expect(digitsOf(out.kept.get(0) ?? "")).toBe("");
			expect(digitsOf(out.kept.get(1) ?? "")).toBe("");
		},
	);
});
