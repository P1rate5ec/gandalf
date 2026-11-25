import { describe, expect, test } from "vitest";
import { formatMoneyForSpeech } from "../../../src/domain/pricing/index.js";
import { renderForSpeech } from "../../../src/domain/speech/index.js";

describe("put into words", () => {
	test.each([
		[
			"That comes to $1,249.50.",
			"That comes to one thousand two hundred forty-nine dollars and fifty cents.",
		],
		["It is $1.00, or $0.50 each.", "It is one dollar, or fifty cents each."],
		["$0.00 today.", "zero dollars today."],
		[
			"Monday, January 7th at 10:30 AM.",
			"Monday, January seventh at ten thirty AM.",
		],
		["at 9:05 a.m. or 5 PM", "at nine oh five AM or five PM"],
		["from 12:00 PM", "from twelve PM"],
		["March 4th, 2031 works.", "March fourth, twenty thirty-one works."],
		["on 2030-01-31.", "on January thirty-first, twenty thirty."],
		[
			"Call (416) 555-0123.",
			"Call four one six, five five five, zero one two three.",
		],
		["+14165550123", "four one six, five five five, zero one two three"],
		[
			"Your order number is 48213.",
			"Your order number is four eight two one three.",
		],
		["Visit number 0042.", "Visit number zero zero four two."],
	])("%s", (written, spoken) => expect(renderForSpeech(written)).toBe(spoken));
});

describe("left exactly as written", () => {
	test.each([
		"$20k",
		"$5 million",
		"$5-10",
		"$1,24.50",
		"$5.000",
		"-$5.00",
		"US$5.00",
		"$5 USD",
		"12.50 EUR",
		"3:4 mix",
		"9-5 PM",
		"13:00 PM",
		"at 25:00",
		"February 31st",
		"June 2th",
		"You may 5",
		"May 5 of you",
		"2030-02-31",
		"order 500 bricks",
		"555-0123",
		"416-555-01234",
		"4111 1111 1111 1111",
		"4111-1111-1111-1111",
		"$4111111111111111",
		"order number 4111111111111111",
		"part A1-4165550123",
		"4 1 6, 5 5 5, 0 1 2 3",
		"version 1.2.3",
		"",
	])("%j", (written) => expect(renderForSpeech(written)).toBe(written));
});

/** The other way round, written apart from the code under test. */
const ONES =
	"zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
		" ",
	);
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(
	" ",
);
const SCALE: Record<string, number> = {
	thousand: 1e3,
	million: 1e6,
	billion: 1e9,
};
function numberOf(words: string): number {
	let total = 0;
	let group = 0;
	for (const w of words.split(/[ -]/)) {
		if (ONES.includes(w)) group += ONES.indexOf(w);
		else if (TENS.includes(w)) group += 10 * TENS.indexOf(w);
		else if (w === "hundred") group *= 100;
		else {
			total += group * (SCALE[w] ?? Number.NaN);
			group = 0;
		}
	}
	return total + group;
}
function centsOf(spoken: string): number {
	const match = /^(?:(.+?) dollars?)?(?: and )?(?:(.+?) cents?)?$/.exec(spoken);
	return (
		100 * (match?.[1] === undefined ? 0 : numberOf(match[1])) +
		(match?.[2] === undefined ? 0 : numberOf(match[2]))
	);
}

describe("never another amount, time or digit", () => {
	let seed = 7;
	const next = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed % n;
	};
	test("every amount reads back as itself", () => {
		const amounts = [0, 1, 99, 100, 101, 2147483647, 100000000];
		for (let i = 0; i < 4000; i++)
			amounts.push(next([100, 10000, 1000000, 2147483647][i % 4] as number));
		for (const cents of amounts) {
			const spoken = renderForSpeech(formatMoneyForSpeech(cents, "CAD"));
			expect(spoken).not.toMatch(/\d/);
			expect(centsOf(spoken), spoken).toBe(cents);
		}
	});
	test("every time of day reads back as itself", () => {
		for (let h = 1; h <= 12; h++)
			for (let m = 0; m < 60; m++) {
				const spoken = renderForSpeech(`${h}:${String(m).padStart(2, "0")} PM`);
				const [hour, ...rest] = spoken
					.replace(/ PM$/, "")
					.replace(" oh ", " ")
					.split(" ");
				expect(numberOf(hour as string)).toBe(h);
				expect(rest.length === 0 ? 0 : numberOf(rest.join(" "))).toBe(m);
			}
	});
	test("every phone number keeps its ten digits in order", () => {
		for (let i = 0; i < 500; i++) {
			const digits = String(1000000000 + next(2147483647) * 4).slice(0, 10);
			const words = renderForSpeech(`+1${digits}`).replace(/,/g, "").split(" ");
			expect(words.map((w) => ONES.indexOf(w)).join("")).toBe(digits);
		}
	});
	test("a hostile text costs little and throws nothing", () => {
		const started = performance.now();
		for (const part of [
			"$1,",
			"1-",
			"January ",
			"4 1",
			"(416) ",
			"order number ",
		])
			renderForSpeech(part.repeat(4000));
		expect(performance.now() - started).toBeLessThan(5000);
	});
});
