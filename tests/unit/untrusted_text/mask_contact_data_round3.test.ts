import { describe, expect, it } from "vitest";
import {
	maskContactData,
	NUMBER_MASK,
} from "../../../src/domain/safety/mask_contact_data.js";
import { cleanUntrustedText } from "../../../src/domain/safety/untrusted_text.js";

/**
 * Round 3, finding N1 (security review of the owner rules).
 *
 * A digit group absorbs every combining mark after each of its digits and counts only
 * the digits. So emoji keycap digits (a digit, optionally the variation selector 16,
 * then U+20E3), digits carrying an accent and digits carrying an overlay are masked
 * like plain digits, also between ordinary separators, in either order of masking and
 * cleaning; the marks after the last digit go with the mask.
 *
 * Every number is fictional.
 */

const VS16 = "\ufe0f";
const KEYCAP = "\u20e3";
const ACUTE = "\u0301";
const OVERLAY = "\u0335";

const marked = (digits: string, mark: string) =>
	[...digits].map((digit) => `${digit}${mark}`).join("");

function bothOrders(input: string): [string, string] {
	return [
		cleanUntrustedText(maskContactData(input).text),
		maskContactData(cleanUntrustedText(input)).text,
	];
}

describe("N1: the review's inputs", () => {
	const CASES: readonly (readonly [string, string])[] = [
		["keycaps", marked("5551234567", KEYCAP)],
		[
			"emoji keycaps with the variation selector",
			marked("5551234", `${VS16}${KEYCAP}`),
		],
		["digits with a combining acute accent", marked("5551234", ACUTE)],
		["digits with a combining overlay", marked("5551234", OVERLAY)],
	];
	for (const [label, input] of CASES) {
		it(`masks ${label}`, () => {
			expect(maskContactData(input)).toEqual({ text: NUMBER_MASK, masked: 1 });
		});
		it(`masks ${label} in either order with cleaning`, () => {
			expect(bothOrders(`call ${input} now`)).toEqual([
				`call ${NUMBER_MASK} now`,
				`call ${NUMBER_MASK} now`,
			]);
		});
	}
});

describe("N1: marked digits between ordinary separators", () => {
	const CASES: readonly string[] = [
		`${marked("555", KEYCAP)}-${marked("123", KEYCAP)}-${marked("4567", KEYCAP)}`,
		`${marked("555", `${VS16}${KEYCAP}`)} ${marked("1234", `${VS16}${KEYCAP}`)}`,
		`(${marked("555", ACUTE)}) ${marked("123", ACUTE)}.${marked("4567", ACUTE)}`,
		`${marked("555", OVERLAY)} / ${marked("123", OVERLAY)} / ${marked("4567", OVERLAY)}`,
		`555 ${marked("123", KEYCAP)} 4567`,
		`5${ACUTE}${ACUTE}${ACUTE}${ACUTE}5 5${OVERLAY}${KEYCAP} 1234`,
		`${marked("555", "\u0336\u0347\u0301")} dash ${marked("1234", "\u20dd")}`,
	];
	for (const input of CASES) {
		it(`masks ${JSON.stringify(input)}`, () => {
			expect(maskContactData(input)).toEqual({ text: NUMBER_MASK, masked: 1 });
			expect(bothOrders(input)).toEqual([NUMBER_MASK, NUMBER_MASK]);
		});
	}

	it("keeps the text around the mask, the marks after the last digit included in it", () => {
		expect(
			maskContactData(`roof: ${marked("5551234", ACUTE)}, thanks`).text,
		).toBe(`roof: ${NUMBER_MASK}, thanks`);
	});
});

describe("N1: only the digits count", () => {
	it("does not mask six marked digits, however many marks they carry", () => {
		for (const input of [
			marked("555123", KEYCAP),
			marked("555123", `${ACUTE}${ACUTE}${ACUTE}`),
			`12${ACUTE.repeat(12)}`,
			`${marked("555", OVERLAY)} ${marked("123", OVERLAY)}`,
		]) {
			expect(maskContactData(input).masked, JSON.stringify(input)).toBe(0);
		}
	});

	it("leaves accented words alone", () => {
		const result = maskContactData("Jose\u0301 a\u0301nd Ren\u00e9e, room 5");
		expect(result.masked).toBe(0);
		expect(result.text).not.toContain(NUMBER_MASK);
		expect(result.text).toContain("room 5");
	});
});

/** Deterministic pseudo-random source (mulberry32). */
function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}
function pick<T>(random: () => number, items: readonly T[]): T {
	const item = items[Math.floor(random() * items.length)];
	if (item === undefined) throw new Error("empty list");
	return item;
}
const between = (random: () => number, low: number, high: number): number =>
	low + Math.floor(random() * (high - low + 1));

/** Combining marks of every kind: nonspacing, spacing and enclosing. */
const MARKS = [
	"\u0300",
	"\u0301",
	"\u0308",
	"\u0327",
	"\u0335",
	"\u0336",
	"\u0338",
	"\u0347",
	"\u0483",
	"\u0903",
	"\u0e49",
	"\u1ab0",
	"\u1dc0",
	"\u20d2",
	"\u20dd",
	"\u20de",
	"\u20e3",
	"\ufe20",
].filter((mark) => /^\p{M}$/u.test(mark));
const SEPARATORS = ["", " ", "-", ".", " - ", "/", "  ", " dash "];

describe("N1: property over random marks after each digit (1,000 runs)", () => {
	it("masks the number in either order, the marks absorbed", () => {
		const random = seeded(20261116);
		for (let run = 0; run < 1_000; run++) {
			let remaining = between(random, 7, 12);
			const groups: string[] = [];
			while (remaining > 0) {
				const size = Math.min(remaining, between(random, 1, 4));
				let group = "";
				for (let i = 0; i < size; i++) {
					group += String(between(random, 0, 9));
					if (random() < 0.15) group += VS16;
					const count = between(random, 0, 3);
					for (let m = 0; m < count; m++) group += pick(random, MARKS);
				}
				groups.push(group);
				remaining -= size;
			}
			let number = groups[0] ?? "";
			for (const group of groups.slice(1))
				number += `${pick(random, SEPARATORS)}${group}`;
			const input = `roof ${number} thanks`;
			const label = `run ${run}: ${JSON.stringify(input)}`;
			const [maskThenClean, cleanThenMask] = bothOrders(input);
			expect(maskThenClean, label).toBe(`roof ${NUMBER_MASK} thanks`);
			expect(cleanThenMask, label).toBe(`roof ${NUMBER_MASK} thanks`);
		}
	});
});
