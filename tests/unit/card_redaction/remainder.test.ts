// D-126 (D10 round 2; the CTO's rule, fail closed): after a mark, any digit run the masked window
// touches or that continues it (joined by the separators the run finder joins: spaces, dashes, dots,
// digit words, full-width digits) is masked too: no digit is left beside the mark. In one text
// (redactCardNumbers), across turns (detectCrossTurnCard, CardScreen) and in the live trail (the
// provider guard). Before D-126 main left a card's last digits there ("call me at [mark] 1111 1111").
//
// The "continuation" cases check first that no 13 to 19 digit Luhn window touches the digits after
// the card (in any path, the trail's joining across words included), so the only reason for them to
// go is the continuation rule. The control keeps digits said after words that are not separators.
//
// Published test cards and 555 numbers only.
import { describe, expect, test } from "vitest";
import {
	CardScreen,
	detectCrossTurnCard,
	CARD_REDACTION_MARK as MARK,
	passesLuhn,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";
import { guardCallerCardTexts } from "../../../src/receptionist/provider_card_guard.js";

const CARD = "4111111111111111";

const digitsOf = (text: string) => text.replace(/\D/g, "");

/** Every input through one screen: what is kept of each. */
function screened(texts: readonly string[]): string[] {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	texts.forEach((text, seq) => {
		const out = screen.push(seq, text, "speech");
		kept.set(seq, out.text);
		for (const item of out.burned) kept.set(item.seq, item.text);
	});
	return [...kept.values()];
}

/** Every input as the call history holds it, through the last check before a model request. */
function guarded(texts: readonly string[]): string[] {
	return guardCallerCardTexts(
		texts.map((text) => ({ role: "user" as const, text })),
	).map((message) => ("text" in message ? message.text : ""));
}

const PATHS = [
	["CardScreen", screened],
	["the provider guard", guarded],
] as const;

/**
 * The precondition of a continuation case: `card` passes Luhn, and no 13 to 19 digit window of
 * `card` + `tail` that holds a digit of `tail` does, so only the continuation rule masks the tail.
 */
function expectOnlyContinuation(card: string, tail: string): void {
	expect(passesLuhn(card)).toBe(true);
	const all = card + tail;
	for (let at = 0; at < all.length; at++)
		for (let length = 13; length <= 19 && at + length <= all.length; length++)
			if (at + length > card.length)
				expect(
					passesLuhn(all.slice(at, at + length)),
					`window ${all.slice(at, at + length)}`,
				).toBe(false);
}

describe("D-126, one text: no digit is left beside the mark", () => {
	test("the CTO's example: a phone, then a card; the 18-digit Luhn window from the phone takes it, and the card's last eight go too", () => {
		// 416555010841111111 passes Luhn (18): the window from the phone's first digit (D-119).
		expect(passesLuhn("416555010841111111")).toBe(true);
		const text = "call me at 416 555 0108 4111 1111 1111 1111";
		expect(redactCardNumbers(text)).toEqual({
			text: `call me at ${MARK}`,
			redactions: 1,
		});
		for (const [path, through] of PATHS)
			expect(through([text]), path).toEqual([`call me at ${MARK}`]);
	});

	test.each([
		["20 digits", "1111"],
		["22 digits", "111111"],
		["24 digits", "11111111"],
	])(
		"%s with no phone: the card and the digits after it are one mark",
		(_what, tail) => {
			expectOnlyContinuation(CARD, tail);
			const text = `it is 4111 1111 1111 1111 ${tail.replace(/(\d{4})(?=\d)/g, "$1 ")}`;
			expect(digitsOf(text)).toBe(CARD + tail);
			expect(redactCardNumbers(text)).toEqual({
				text: `it is ${MARK}`,
				redactions: 1,
			});
			for (const [path, through] of PATHS)
				expect(through([text]), path).toEqual([`it is ${MARK}`]);
		},
	);

	test.each([
		["a dash", "my card is 4111-1111-1111-1111-1111", "1111"],
		["a dot", "my card is 4111.1111.1111.1111.1111", "1111"],
		["digit words", "my card is 4111 1111 1111 1111 four five", "45"],
		["full-width digits", "my card is 4111 1111 1111 1111 ４５", "45"],
		[
			"a dash, then more text",
			"my card is 4111 1111 1111 1111-1111, thanks",
			"1111",
		],
	])("continued across %s: masked too", (_what, text, tail) => {
		expectOnlyContinuation(CARD, tail);
		const expected = text.endsWith(", thanks")
			? `my card is ${MARK}, thanks`
			: `my card is ${MARK}`;
		expect(redactCardNumbers(text)).toEqual({
			text: expected,
			redactions: 1,
		});
		for (const [path, through] of PATHS)
			expect(through([text]), path).toEqual([expected]);
	});
});

describe("D-126, across turns: the next turn's leading digits continue the masked run", () => {
	test("detectCrossTurnCard: the CTO's example over two turns leaves no digit of the card", () => {
		// The window from the phone's first digit takes the card's first eight digits; the other
		// eight, in the same turn, continue it.
		const out = detectCrossTurnCard(
			"call me at 416 555 0108",
			"4111 1111 1111 1111",
		);
		expect(out.redactions).toBe(1);
		expect(out.previous).toBe(`call me at ${MARK}`);
		expect(out.current).toBe(MARK);
	});

	test.each(PATHS)(
		"%s: the CTO's example over two turns leaves no digit of the card",
		(_path, through) => {
			const [first = "", second = ""] = through([
				"call me at 416 555 0108",
				"4111 1111 1111 1111",
			]);
			// Which window wins does not matter for the card: the phone stays whole or is masked
			// whole (never a fragment of it), and no digit of the card is left.
			expect(["4165550108", ""]).toContain(digitsOf(first));
			expect(second).toBe(MARK);
		},
	);

	test.each(PATHS)(
		"%s: a whole card, then four more digits in the next turn",
		(_path, through) => {
			expectOnlyContinuation(CARD, "1111");
			expect(
				through(["my card number is 4111 1111 1111 1111", "1111"]),
			).toEqual([`my card number is ${MARK}`, MARK]);
		},
	);

	test.each(PATHS)(
		"%s: a whole card, then digit words in the next turn",
		(_path, through) => {
			expectOnlyContinuation(CARD, "45");
			expect(
				through(["my card number is 4111 1111 1111 1111", "four five"]),
			).toEqual([`my card number is ${MARK}`, MARK]);
		},
	);
});

/** The precondition of a glued-group case: `digits` holds a 13 to 19 digit Luhn window. */
function expectHoldsCard(digits: string): void {
	let found = false;
	for (let at = 0; at < digits.length; at++)
		for (
			let length = 13;
			length <= 19 && at + length <= digits.length;
			length++
		)
			if (passesLuhn(digits.slice(at, at + length))) found = true;
	expect(found, digits).toBe(true);
}

describe("D-126, a single glued group of 20 or more digits that holds a card: no digit of it is left", () => {
	// Invariant 6, fail closed: a group longer than any card is no reason to keep the card in it.
	test.each([
		["20 digits, the card and four more", "41111111111111111111", MARK],
		[
			"19 digits after card words, the card and three more",
			"card 4111111111111111123",
			`card ${MARK}`,
		],
		["26 digits", "it is 41111111111111111111112222", `it is ${MARK}`],
	])("one text, %s", (_what, text, expected) => {
		expectHoldsCard(digitsOf(text));
		expect(redactCardNumbers(text)).toEqual({ text: expected, redactions: 1 });
		for (const [path, through] of PATHS)
			expect(through([text]), path).toEqual([expected]);
	});

	test("across turns, detectCrossTurnCard: the card starts in one turn and ends inside a glued 20-digit group", () => {
		expectHoldsCard("411111111111111111111111");
		const out = detectCrossTurnCard("it is 4111", "11111111111111111111");
		expect(out.redactions).toBe(1);
		expect(out.previous).toBe(`it is ${MARK}`);
		expect(out.current).toBe(MARK);
	});

	test.each(PATHS)(
		"across turns, %s: the card starts in one turn and ends inside a glued 20-digit group",
		(_path, through) => {
			expect(through(["it is 4111", "11111111111111111111"])).toEqual([
				`it is ${MARK}`,
				MARK,
			]);
		},
	);

	test.each(PATHS)(
		"across turns, %s: a glued 20-digit group said in the next turn",
		(_path, through) => {
			expectHoldsCard("41111111111111111111");
			expect(through(["my card number is", "41111111111111111111"])).toEqual([
				"my card number is",
				MARK,
			]);
		},
	);
});

describe("control: digits after words that are not separators are kept", () => {
	test("one text: '... [mark] for 14 boxes' (redactCardNumbers and CardScreen)", () => {
		// The provider guard is not pinned here: it already masks short digits said after a card
		// in the same message ("for [mark] boxes"), which is stricter and allowed (fail closed).
		expectOnlyContinuation(CARD, "14");
		const text = "my card is 4111 1111 1111 1111 for 14 boxes";
		expect(redactCardNumbers(text)).toEqual({
			text: `my card is ${MARK} for 14 boxes`,
			redactions: 1,
		});
		expect(screened([text])).toEqual([`my card is ${MARK} for 14 boxes`]);
	});

	test.each(PATHS)(
		"%s: the next turn starts with words, then digits",
		(_path, through) => {
			expectOnlyContinuation(CARD, "14");
			expect(
				through(["my card number is 4111 1111 1111 1111", "the house is 14"]),
			).toEqual([`my card number is ${MARK}`, "the house is 14"]);
		},
	);
});
