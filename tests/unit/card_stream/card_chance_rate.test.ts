// S-4 (CD-2; security review of 2026-11-25). A phone number and the ordinary digits after it can
// pass for a card by chance, and the number is then withdrawn. How often, per area code, must stay
// under a bound.
//
// How the bounds were chosen. The review measured 416, 403, 437 and 514 today at 0, 10, 10, 9 and 0
// percent (4, 6 and 8 keys, a following address, phone and address in one sentence), and 905, 212 and 778 at 0: a
// prefix that takes one length loses one in ten (the chance of a check digit), and only when the
// digits reach that length. 604 and 613 are at 10, 27, 41, 34 and 10 because `50`, `56`-`58` and
// `6` take every length from 13 to 19. Taking those prefixes at 16 and 19 only gives 604 the rates
// 416 has today, and not joining across words takes the one-sentence rate to 0. So: where 416 is at
// 10, under 16 (600 calls have a standard deviation of 1.2 points, and some hundred cells are
// measured); where 416 is at 0, at most 2. With a leading 1, a four-key entry is 15 digits that a
// UATP card (S-3) may be: one in ten again, under 16.
//
// 305, 365, 367, 368 and 382 begin like a Diners card. The review has no data on them; they are
// held to what they are today, no worse.
import { describe, expect, test } from "vitest";
import { CardScreen, isMadeOfCard } from "../../../src/domain/safety/index.js";

const CALLS = 600;
const ROOM = 600_000;
const ONE_IN_TEN = 0.16;
const NONE = 0.02;
const AS_TODAY = 0.48;

type Input = [text: string, kind: "speech" | "keypad"];

function seeded(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), state | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const CODES =
	"604 613 647 587 506 579 581 639 672 683 416 403 437 514 519 250 226 343 431 438 450 548 819 905 212 778 902 709 780 204 289 306 867 602 650 312 702".split(
		" ",
	);
const DINERS_LIKE = "305 365 367 368 382".split(" ");

interface Shape {
	name: string;
	/** Most of the calls that may lose the phone: without and with a leading 1. */
	plain: number;
	led: number;
	after(phone: string, spaced: string, random: () => number): Input[];
}

const digits = (random: () => number, n: number) =>
	Array.from({ length: n }, () => Math.floor(random() * 10)).join("");
const LETTERS = "ABCEGHJKLMNPRSTVXY";
const letter = (random: () => number) =>
	LETTERS[Math.floor(random() * LETTERS.length)] ?? "A";
const address = (random: () => number) =>
	`${1000 + Math.floor(random() * 9000)} Main Street, ${letter(random)}${digits(random, 1)}${letter(random)} ${digits(random, 1)}${letter(random)}${digits(random, 1)}`;
const keys = (n: number) => (phone: string, _: string, random: () => number) =>
	[
		[`${phone}#`, "keypad"],
		[`${digits(random, n)}#`, "keypad"],
	] as Input[];

const SHAPES: Shape[] = [
	{
		name: "the number keyed, then 4 keys",
		plain: NONE,
		led: ONE_IN_TEN,
		after: keys(4),
	},
	{
		name: "the number keyed, then 6 keys",
		plain: ONE_IN_TEN,
		led: ONE_IN_TEN,
		after: keys(6),
	},
	{
		name: "the number keyed, then 8 keys",
		plain: ONE_IN_TEN,
		led: ONE_IN_TEN,
		after: keys(8),
	},
	{
		name: "the number said, then an address",
		plain: ONE_IN_TEN,
		led: ONE_IN_TEN,
		after: (_, spaced, random) => [
			[`my number is ${spaced}`, "speech"],
			[address(random), "speech"],
		],
	},
	{
		name: "the number and the address in one sentence",
		plain: NONE,
		led: NONE,
		after: (_, spaced, random) => [
			[
				`my number is ${spaced} and the address is ${address(random)}`,
				"speech",
			],
		],
	},
];

/** The share of calls in which the caller's own number is taken for a card's. */
function lost(shape: Shape, code: string, led: boolean): number {
	const random = seeded(Number(code) + (led ? 1_000 : 0));
	let count = 0;
	for (let call = 0; call < CALLS; call++) {
		const local = `${2 + Math.floor(random() * 8)}${digits(random, 2)}`;
		const last = digits(random, 4);
		const phone = `${led ? "1" : ""}${code}${local}${last}`;
		const spaced = `${led ? "1 " : ""}${code} ${local} ${last}`;
		const screen = new CardScreen();
		const taken = shape
			.after(phone, spaced, random)
			.some(([text, kind], seq) =>
				isMadeOfCard(phone, screen.push(seq, text, kind).cards),
			);
		if (taken) count++;
	}
	return count / CALLS;
}

function over(shape: Shape, codes: string[], bound: number, led: boolean) {
	return codes
		.map((code) => `${led ? "1 " : ""}${code}: ${lost(shape, code, led)}`)
		.filter((line) => Number(line.split(": ")[1]) > bound);
}

describe("S-4: how many calls lose the caller's own number to a chance card", () => {
	for (const shape of SHAPES) {
		test(
			`${shape.name}: at most ${shape.plain} in every area code`,
			() => {
				expect(over(shape, CODES, shape.plain, false)).toEqual([]);
			},
			ROOM,
		);

		test(
			`${shape.name}, with a leading 1: at most ${shape.led}`,
			() => {
				expect(over(shape, CODES, shape.led, true)).toEqual([]);
			},
			ROOM,
		);

		test(
			`${shape.name}: an area code that begins like a Diners card, no worse than today`,
			() => {
				expect(over(shape, DINERS_LIKE, AS_TODAY, false)).toEqual([]);
				expect(over(shape, DINERS_LIKE, AS_TODAY, true)).toEqual([]);
			},
			ROOM,
		);
	}
});

/** Published test numbers. */
const TRUE_CARDS: [string, string][] = [
	["Visa", "4012888888881881"],
	["Mastercard", "5425233430109903"],
	["Mastercard, two series", "2223003122003222"],
	["Discover", "6011000990139424"],
	["Maestro, 16 digits", "6759649826438453"],
	["Maestro, 19 digits", "6304939304310009610"],
];

describe("S-4: a true card is still caught", () => {
	for (const [brand, pan] of TRUE_CARDS)
		for (const phone of ["604 555 0123", "416 555 0123", "905 555 0123"])
			test.each([8, 12])(
				`${brand} after ${phone}, the first %i digits keyed and then the rest`,
				(cut) => {
					const screen = new CardScreen();
					const kept = new Map<number, string>();
					const cards: string[] = [];
					const inputs: Input[] = [
						[`my number is ${phone}`, "speech"],
						[`${pan.slice(0, cut)}#`, "keypad"],
						[`${pan.slice(cut)}#`, "keypad"],
					];
					inputs.forEach(([text, kind], seq) => {
						const out = screen.push(seq, text, kind);
						kept.set(seq, out.text);
						for (const item of out.burned) kept.set(item.seq, item.text);
						cards.push(...out.cards);
					});
					// The first part is a card's: a number saved from it is taken back, and it is
					// not kept. (The rest may stay when the first part and the phone already made a
					// chance card: one in ten, the same chance as above.)
					expect(isMadeOfCard(pan.slice(0, cut), cards)).toBe(true);
					expect(kept.get(1)).not.toContain(pan.slice(0, cut));
				},
			);

	test.each(TRUE_CARDS)(
		"%s in two keyed parts, no phone before it",
		(_, pan) => {
			const screen = new CardScreen();
			screen.push(0, "I want to pay", "speech");
			screen.push(1, `${pan.slice(0, 12)}#`, "keypad");
			const out = screen.push(2, `${pan.slice(12)}#`, "keypad");
			expect(isMadeOfCard(pan, out.cards)).toBe(true);
			expect(out.text).not.toContain(pan.slice(12));
			expect(out.burned.map((item) => item.seq)).toEqual([1]);
		},
	);

	test.each(TRUE_CARDS)(
		"%s said in two parts of one sentence about a card",
		(_, pan) => {
			const screen = new CardScreen();
			const out = screen.push(
				0,
				`my card starts with ${pan.slice(0, 8)} and the rest of it is ${pan.slice(8)}`,
				"speech",
			);
			expect(isMadeOfCard(pan, out.cards)).toBe(true);
			expect(out.text).not.toContain(pan.slice(0, 8));
		},
	);
});
