import { describe, expect, test } from "vitest";
import {
	CardScreen,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";

/*
 * RD2-Q4: edge review of RD-2 round 1 (f2f926b). "RD2-F<n>:" tests are findings; "guard:" tests
 * hold where the build is right. Cards are published test numbers; phones are 555-01xx.
 */

const MARK = "[card number removed]";
const CARD = "4111111111111111";

type Input = string | { keys: string };

/** What the live trail says of the last input, and what it keeps of every input. */
function screened(inputs: readonly Input[]) {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	let last: ReturnType<CardScreen["push"]> | undefined;
	inputs.forEach((input, seq) => {
		const keyed = typeof input !== "string";
		last = screen.push(
			seq,
			keyed ? input.keys : input,
			keyed ? "keypad" : "speech",
		);
		kept.set(seq, last.text);
		for (const earlier of last.burned) kept.set(earlier.seq, earlier.text);
	});
	if (last === undefined) throw new Error("no input");
	return { last, texts: [...kept.values()] };
}

const eightLeft = (text: string): string[] => {
	const digits = text.replace(/\D/g, "");
	const found: string[] = [];
	for (let i = 0; i + 8 <= CARD.length; i++)
		if (digits.includes(CARD.slice(i, i + 8))) found.push(CARD.slice(i, i + 8));
	return found;
};

/*
 * `windowed` says the input's own digits hold a card window; the keypad takes a lone 1 or 2 with
 * windowed false for the caller's yes (input_handlers.ts). It is read from the engine's items by
 * the input's place in the trail AFTER the trail was trimmed, so on a push that drops earlier
 * inputs it is another input's flag.
 */
describe("the windowed flag is the input's own", () => {
	test("RD2-F1: after 'the unit is 120', 'my card is 4242 4242 4242 4242' is windowed", () => {
		const { last, texts } = screened([
			"the unit is 120",
			"my card is 4242 4242 4242 4242",
		]);
		expect(texts[1]).toBe(`my card is ${MARK}`);
		expect(last.windowed).toBe(true);
	});

	test.each([45, 46, 47])(
		"RD2-F2: after %i keys, the key '1' that completes a card is windowed (not a yes)",
		(before) => {
			const { last } = screened([
				...Array.from({ length: before }, () => ({ keys: "7" })),
				"hmm",
				{ keys: "411111111111111" },
				"hmm",
				{ keys: "1" },
			]);
			/* The card is whole only with this key. */
			expect(last.redactions).toBeGreaterThan(0);
			expect(last.windowed).toBe(true);
		},
	);

	test("guard: in a short call the key that completes a card is windowed", () => {
		const { last } = screened([
			{ keys: "411111111111111" },
			"hmm",
			{ keys: "1" },
		]);
		expect(last.windowed).toBe(true);
	});

	test.each([
		["at once", [`my card is ${CARD}`, { keys: "1" }]],
		[
			"after an unrelated number and 'hmm'",
			["the unit is 120", `my card is ${CARD}`, "hmm", { keys: "1" }],
		],
	] as const)(
		"guard: a key after a complete card, %s, is not windowed",
		(_label, inputs) => {
			expect(screened(inputs).last.windowed).toBe(false);
		},
	);
});

/*
 * Ruling 6(i) reads the key only when it has no window digit of its own. Windows may end at any
 * digit, so the key often completes one by chance with the card's tail: measured about 35 to 43%
 * of keys 1 or 2 keyed straight after a random Visa, Mastercard or Amex (2,000 each).
 */
describe("RD2-F3: the caller's key after a complete card is read as a key", () => {
	test("RD2-F3: 'my card is 4111 1111 1111 1111' then key '2#' (a no)", () => {
		const { last } = screened([`my card is ${CARD}`, { keys: "2#" }]);
		expect(last.windowed).toBe(false);
	});
});

describe("guards: the reach limit does not cut a card short", () => {
	const noise = (n: number) => Array.from({ length: n }, () => "12").join(" ");
	const phones = (n: number) =>
		Array.from({ length: n }, () => "416 555 0101").join(", ");

	test.each([
		[
			"in the middle of 400 two-digit groups",
			`${noise(200)} ${CARD} ${noise(200)}`,
		],
		[
			"grouped, between 300 groups",
			`${noise(150)} 4111 1111 1111 1111 ${noise(150)}`,
		],
		["after 40 phones", `${phones(40)}, ${CARD}`],
		["before 40 phones", `${CARD}, ${phones(40)}`],
		["between phones", `${phones(5)} 4111 1111 1111 1111 ${phones(5)}`],
		["after 19 digits", `1234567890123456789 ${CARD}`],
		["after 57 digits", `${"1".repeat(57)} ${CARD}`],
		[
			"one digit a group, between 100 groups",
			`${noise(50)} ${[...CARD].join(" ")} ${noise(50)}`,
		],
		[
			"long separators between the groups",
			"4111 - - - dash - - 1111 um uh um , , 1111 . . . 1111",
		],
	])("guard: a card %s is gone", (_label, text) => {
		expect(eightLeft(redactCardNumbers(text).text)).toEqual([]);
	});
});

describe("guards: the narrowed count words", () => {
	test.each([
		"four one one one next one one one one next one one one one last one one one one",
		"my card is 4111 next one one one one 1111 1111",
		"my card is 4111 next one, one one one, 1111 1111",
		"card: first four one one one then one one one one one one one one one one one one",
	])("guard: %s", (text) => {
		expect(eightLeft(redactCardNumbers(text).text)).toEqual([]);
	});

	test("guard: a lone count word is kept and the card around it goes (RD-116's shape)", () => {
		const out = redactCardNumbers(
			`my card is ${CARD} and the last one is mine`,
		).text;
		expect(out).toContain("last one is mine");
		expect(eightLeft(out)).toEqual([]);
	});
});

describe("guards: a phone said alone is kept (invariant 7)", () => {
	test.each([
		"416 555 0101",
		"+14165550101",
		"14165550101",
		"+49 1234 567890",
		"+491234567890",
	])("guard: %s", (phone) => {
		for (const text of [phone, `call me at ${phone}`])
			expect(redactCardNumbers(text).text).toBe(text);
		const { texts } = screened(["can I pay by card", phone]);
		expect(texts[1]).toBe(phone);
	});
});
