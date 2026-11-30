import { describe, expect, test } from "vitest";
import {
	CardScreen,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";
import { guardCallerCardTexts } from "../../../src/receptionist/provider_card_guard.js";

/*
 * RD2-Q3: edge review of RD-2's build 1 (c66d380). RD2-E<n> are findings; "guard:" tests hold
 * where the build is right. Cards are published test numbers or made up; phones are 555-01xx.
 */

const MARK = "[card number removed]";
const WORDS = [
	"zero",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
];
const said = (digits: string): string =>
	[...digits].map((d) => WORDS[Number(d)]).join(" ");

const VISA = "4111111111111111";
const AMEX = "378282246310005";

/** The digits still readable, digit words read as digits. */
const readable = (texts: readonly string[]): string =>
	texts
		.join(" ")
		.replace(new RegExp(`\\b(${WORDS.join("|")})\\b`, "g"), (word) =>
			String(WORDS.indexOf(word)),
		)
		.replace(/\D/g, "");

/** The runs of eight digits of a card that can still be read. */
function leftOf(card: string, texts: readonly string[]): string[] {
	const left = readable(texts);
	const found: string[] = [];
	for (let i = 0; i + 8 <= card.length; i++) {
		const run = card.slice(i, i + 8);
		if (left.includes(run)) found.push(run);
	}
	return found;
}

type Turn = string | { keys: string };

/** What the live trail keeps of each turn, and the cards it names. */
function trail(turns: readonly Turn[]) {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	const cards: string[] = [];
	turns.forEach((turn, seq) => {
		const keyed = typeof turn !== "string";
		const out = screen.push(
			seq,
			keyed ? turn.keys : turn,
			keyed ? "keypad" : "speech",
		);
		kept.set(seq, out.text);
		cards.push(...out.cards);
		for (const earlier of out.burned) kept.set(earlier.seq, earlier.text);
	});
	return { texts: [...kept.values()], cards };
}

/** What the provider guard would send to the model. */
const guarded = (turns: readonly string[]): string[] =>
	guardCallerCardTexts(
		turns.map((text) => ({ role: "user" as const, text })),
	).map((message) => ("text" in message ? message.text : ""));

/*
 * The count-word rule (rc-b) drops "two, three, four, five, six, eight" before a turn's first
 * other digit, and any digit word right after "next/last/first/other/final", while card words
 * are live. A card read out in words begins with exactly those words.
 */
describe("a card read out after card words were said", () => {
	test.each([
		[
			"RD2-E1: a Visa all in words, in the turn after 'can I pay by card'",
			VISA,
			["can I pay by card", said(VISA)],
		],
		[
			"RD2-E2: 'four one one one' then digits, in the turn after 'can I pay by card'",
			VISA,
			["can I pay by card", "four one one one 1111 1111 1111"],
		],
		[
			"RD2-E3: an American Express in words after 'my card number'",
			AMEX,
			["my card number", said(AMEX)],
		],
		[
			"RD2-E4: a Visa in words, four a turn, after 'my card number is'",
			VISA,
			[
				"my card number is",
				said("4111"),
				said("1111"),
				said("1111"),
				said("1111"),
			],
		],
	])("%s", (_name, card, turns) => {
		const live = trail(turns);
		expect({
			trail: leftOf(card, live.texts),
			model: leftOf(card, guarded(turns)),
			named: live.cards,
		}).toEqual({ trail: [], model: [], named: [card] });
	});

	test("RD2-E5: one text that names the card after it: 'four two four two 4242 4242 4242 visa'", () => {
		const out = redactCardNumbers("four two four two 4242 4242 4242 visa").text;
		expect(out).toBe(`${MARK} visa`);
	});

	/* The spec's count is "a lone digit word" after "next"; here three more follow it. */
	test("RD2-E6: 'my card is 4111 next one one one one 1111 1111'", () => {
		const out = redactCardNumbers(
			"my card is 4111 next one one one one 1111 1111",
		).text;
		expect(leftOf(VISA, [out])).toEqual([]);
	});
});

/* Spec L: one text of 200,000 characters in at most 1 second and 3 times main's time. */
describe("long inputs stay fast", () => {
	const timed = (text: string): number => {
		const from = performance.now();
		redactCardNumbers(text);
		return performance.now() - from;
	};
	// E7 and E8 measure the CPU time of the call (user + system, process.cpuUsage), not wall time:
	// under machine load (load average 70 to 190 on this machine) wall time counts the time the
	// process waits for a CPU, which says nothing about the code. The 1 s limit is unchanged.
	const cpuTimed = (text: string): number => {
		const from = process.cpuUsage();
		redactCardNumbers(text);
		const used = process.cpuUsage(from);
		return (used.user + used.system) / 1_000;
	};

	test("RD2-E7: 4,000 phone numbers in a row (52,000 characters) in under 1 second", () => {
		const text = Array.from({ length: 4_000 }, () => "416 555 0101").join(" ");
		expect(cpuTimed(text)).toBeLessThan(1_000);
	}, 60_000);

	test("RD2-E8: 10,000 card numbers in a row (200,000 characters) in under 1 second", () => {
		const text = Array.from(
			{ length: 10_000 },
			() => "4242 4242 4242 4242",
		).join(" ");
		expect(cpuTimed(text)).toBeLessThan(1_000);
	}, 60_000);

	test("guard: 100,000 spaced zeros in under 3 seconds", () => {
		const text = Array.from({ length: 100_000 }, () => "0").join(" ");
		expect(timed(text)).toBeLessThan(3_000);
	}, 60_000);
});

describe("guards: where the build is right", () => {
	test("guard: a card one digit a turn is gone from every turn", () => {
		const turns = ["my card", ...VISA];
		expect(leftOf(VISA, trail(turns).texts)).toEqual([]);
		expect(leftOf(VISA, guarded(turns))).toEqual([]);
	});

	test.each([
		["one key", "2"],
		["three keys", "123"],
	])("guard: a card said around a keypad entry of %s", (_name, keys) => {
		const live = trail(["4111 1111", { keys }, "1111 1111"]);
		expect(leftOf(VISA, live.texts)).toEqual([]);
	});

	test("guard: a card in three turns with filler and quiet turns between", () => {
		const turns = ["my card is 4111 1111", "hmm", "okay", "um 1111 1111"];
		expect(leftOf(VISA, trail(turns).texts)).toEqual([]);
		expect(leftOf(VISA, guarded(turns))).toEqual([]);
	});

	test("guard: a card in words with no card words said is gone", () => {
		expect(leftOf(VISA, trail(["hello", said(VISA)]).texts)).toEqual([]);
	});

	test("guard: a Mastercard in words, count words only, after 'my card number'", () => {
		const card = "5555555555554444";
		expect(leftOf(card, trail(["my card number", said(card)]).texts)).toEqual(
			[],
		);
	});

	test.each([
		"4111+1111+1111+1111",
		"4111、1111、1111、1111",
		"4111=1111=1111=1111",
	])("guard: %s is not left readable", (text) => {
		expect(leftOf(VISA, [redactCardNumbers(text).text])).toEqual([]);
	});

	test.each(["+14165550101", "14165550101", "416-555-0101", "416 555 0101"])(
		"guard: a phone said alone is kept: %s",
		(phone) => {
			expect(redactCardNumbers(phone).text).toBe(phone);
			const turns = ["can I pay by card", phone];
			expect(trail(turns).texts[1]).toBe(phone);
		},
	);
});
