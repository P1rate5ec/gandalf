import { describe, expect, it } from "vitest";
import {
	EMAIL_MASK,
	MAX_SYMBOL_GAP,
	maskContactData,
	NUMBER_MASK,
} from "../../../src/domain/safety/mask_contact_data.js";
import { normalizeSpokenText } from "../../../src/domain/safety/normalize_text.js";
import { cleanUntrustedText } from "../../../src/domain/safety/untrusted_text.js";

/**
 * Round 2 of the masking rules (security review findings F2, F3 and F4).
 *
 * F2: masking is safe in either order with cleaning. Every character the cleaner
 * removes (controls, format and default-ignorable characters, tag characters,
 * variation selectors, the combining grapheme joiner, Hangul fillers, whole escape
 * sequences) is treated as absent, or as a gap, before digit runs are found. So
 * mask-then-clean and clean-then-mask both leave no run of seven or more digits.
 * F3: a run of up to MAX_SYMBOL_GAP (3) punctuation or symbol characters between digit
 * groups is a gap; a longer run is not, unless it is made only of the round-1
 * separators (. , / ( ) -), which stay gaps at any length as round 1 pinned them (the
 * whole gap is still at most 24 characters).
 * F4: newly masked: digits and digit words run together with no space; "o" and
 * "nought" as zero inside a run; a percent-encoded at sign; a quoted local part; the
 * ideographic and fullwidth full stops. Still KNOWN LIMITS (pinned as not masked):
 * number words with no separator at all, spoken and bracketed emails, numbers split by
 * ordinary words. Still RECORDED OVER-MASKING (pinned): dates, large prices, order
 * numbers, the digits of an IP-literal email domain.
 *
 * Every number and address is fictional.
 */

const ESC = "\u001b";

function masks(input: string): string {
	return maskContactData(input).text;
}

/** The separators the review used, plus their neighbours; each one the cleaner removes. */
const REMOVED_SEPARATORS: readonly (readonly [string, string])[] = [
	["NUL", "\u0000"],
	["BEL", "\u0007"],
	["DEL", "\u007f"],
	["C1 control", "\u0080"],
	["tag space", "\u{e0020}"],
	["tag letter", "\u{e0041}"],
	["variation selector 16", "\ufe0f"],
	["variation selector 1", "\ufe00"],
	["variation selector 17", "\u{e0100}"],
	["combining grapheme joiner", "\u034f"],
	["Hangul filler", "\u3164"],
	["Hangul choseong filler", "\u115f"],
	["Hangul jungseong filler", "\u1160"],
	["halfwidth Hangul filler", "\uffa0"],
	["reserved default-ignorable", "\u2065"],
	["Mongolian free variation selector", "\u180b"],
	["Khmer inherent vowel", "\u17b4"],
	["shorthand format control", "\u{1bca1}"],
	["zero-width space", "\u200b"],
	["soft hyphen", "\u00ad"],
	["word joiner", "\u2060"],
	["right-to-left override", "\u202e"],
	["ANSI reset", `${ESC}[m`],
	["ANSI colour", `${ESC}[0;31m`],
	["OSC title", `${ESC}]0;x\u0007`],
	["8-bit CSI", "\u009b31m"],
];

describe("F2: the separators really are removed by the cleaner", () => {
	for (const [label, sep] of REMOVED_SEPARATORS) {
		it(`cleaner removes ${label}`, () => {
			expect(cleanUntrustedText(`a${sep}b`)).toBe("ab");
		});
	}
});

describe("F2: masking and cleaning in either order leave no number", () => {
	for (const [label, sep] of REMOVED_SEPARATORS) {
		const input = `call me 555${sep}123${sep}4567`;
		it(`mask then clean, ${label}`, () => {
			expect(cleanUntrustedText(masks(input))).toBe(`call me ${NUMBER_MASK}`);
		});
		it(`clean then mask, ${label}`, () => {
			expect(masks(cleanUntrustedText(input))).toBe(`call me ${NUMBER_MASK}`);
		});
	}

	it("sees through a removed character inside a group and between digit words", () => {
		expect(cleanUntrustedText(masks("55\u{e0041}5 12\ufe0f3 4567"))).toBe(
			NUMBER_MASK,
		);
		expect(
			cleanUntrustedText(
				masks("five\u034f five five one\u3164 two three four"),
			),
		).toBe(NUMBER_MASK);
	});

	it("sees through a removed character inside an email", () => {
		expect(cleanUntrustedText(masks("pat\u00ad@exam\u200bple.com"))).toBe(
			EMAIL_MASK,
		);
		expect(cleanUntrustedText(masks("pat@example\u{e0020}.com"))).toBe(
			EMAIL_MASK,
		);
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

/**
 * Every single code point the cleaner removes outright, drawn from the classes it is
 * meant to remove (controls, format, default-ignorable), whitespace excluded.
 */
function removedCodePoints(): string[] {
	const out: string[] = [];
	const classes = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
	for (let cp = 0; cp < 0x110000; cp++) {
		if (cp >= 0xd800 && cp <= 0xdfff) continue;
		const char = String.fromCodePoint(cp);
		if (!classes.test(char) || /\s/u.test(char)) continue;
		if (cleanUntrustedText(`a${char}b`) === "ab") out.push(char);
	}
	return out;
}

function digits(random: () => number, length: number): string {
	let out = "";
	for (let i = 0; i < length; i++) out += String(between(random, 0, 9));
	return out;
}

describe("F2: property over separators from the cleaner's removed classes (1,000 runs)", () => {
	const pool = removedCodePoints();
	const sequences = REMOVED_SEPARATORS.filter(
		([, sep]) => sep.startsWith(ESC) || sep.startsWith("\u009b"),
	).map(([, sep]) => sep);

	it("the pool holds every listed single-character separator", () => {
		for (const [label, sep] of REMOVED_SEPARATORS) {
			if ([...sep].length === 1) expect(pool, label).toContain(sep);
		}
		expect(pool.length).toBeGreaterThan(400);
	});

	it("mask-then-clean and clean-then-mask both give the mask", () => {
		const random = seeded(20261116);
		for (let run = 0; run < 1_000; run++) {
			let remaining = between(random, 7, 12);
			const groups: string[] = [];
			while (remaining > 0) {
				const size = Math.min(remaining, between(random, 1, 4));
				groups.push(digits(random, size));
				remaining -= size;
			}
			let number = groups[0] ?? "";
			for (const group of groups.slice(1)) {
				let sep = "";
				const count = between(random, 1, 3);
				for (let i = 0; i < count; i++) {
					sep += random() < 0.15 ? pick(random, sequences) : pick(random, pool);
				}
				number += `${sep}${group}`;
			}
			const input = `roof ${number} thanks`;
			const label = `run ${run}: ${JSON.stringify(input)}`;
			expect(cleanUntrustedText(masks(input)), label).toBe(
				`roof ${NUMBER_MASK} thanks`,
			);
			expect(masks(cleanUntrustedText(input)), label).toBe(
				`roof ${NUMBER_MASK} thanks`,
			);
		}
	});
});

describe("F3: short runs of punctuation or symbols are gaps", () => {
	it("pins the bound at 3", () => {
		expect(MAX_SYMBOL_GAP).toBe(3);
	});

	const ELEVEN = [
		"555_123_4567",
		"555*123*4567",
		"555:123:4567",
		"555|123|4567",
		"555\u00b7123\u00b74567",
		"555\u2022123\u20224567",
		"555'123'4567",
		"555#123#4567",
		"555;123;4567",
		"555=123=4567",
		"555[123]4567",
	];
	for (const input of ELEVEN) {
		it(`masks ${JSON.stringify(input)}`, () => {
			expect(maskContactData(input)).toEqual({ text: NUMBER_MASK, masked: 1 });
		});
	}

	it("masks runs of two and three, with or without spaces around them", () => {
		expect(masks("call 555 ** 123 ** 4567 now")).toBe(
			`call ${NUMBER_MASK} now`,
		);
		expect(masks("555~~~123~~~4567")).toBe(NUMBER_MASK);
		expect(masks("555 ^ 123 ^ 4567")).toBe(NUMBER_MASK);
		expect(masks("555 /*/ 123 /*/ 4567")).toBe(NUMBER_MASK);
	});

	it("does not join across a run of four or more", () => {
		for (const input of [
			"555****1234",
			"555::::1234",
			"555 #### 1234",
			"555-*-*1234",
		]) {
			expect(maskContactData(input), input).toEqual({ text: input, masked: 0 });
		}
	});

	it("keeps the round-1 separators (. , / ( ) -) as gaps at any run length", () => {
		expect(masks("555----123----4567")).toBe(NUMBER_MASK);
		expect(masks("555 .... 123 .... 4567")).toBe(NUMBER_MASK);
		expect(masks("(555)//123,,,,4567")).toBe(NUMBER_MASK);
	});

	it("still ends the mask on the last digit group (trailing punctuation stays)", () => {
		expect(masks("it is 555*123*4567!!")).toBe(`it is ${NUMBER_MASK}!!`);
	});
});

/** Punctuation and symbols the normaliser leaves alone, without @ (an email is masked as one). */
const SYMBOLS = [
	..."!\"#$%&'()*+,-./:;<=>?[\\]^_`{|}~",
	"\u00a1",
	"\u00a6",
	"\u00a7",
	"\u00b6",
	"\u00b7",
	"\u00bf",
	"\u2013",
	"\u2014",
	"\u2020",
	"\u2022",
	"\u2027",
	"\u203b",
	"\u2190",
	"\u2192",
	"\u2605",
	"\u25cf",
	"\u3001",
].filter(
	(char) =>
		/^[\p{P}\p{S}]$/u.test(char) &&
		normalizeSpokenText(char) === char &&
		char !== "@",
);

/** The round-1 separators, which stay gaps at any length (within the 24-character gap). */
const ROUND1_SEPARATORS = new Set([".", ",", "/", "(", ")", "-"]);
const NEW_SYMBOLS = SYMBOLS.filter((char) => !ROUND1_SEPARATORS.has(char));

describe("F3: property over random symbol runs (1,000 runs)", () => {
	it("a run of 1 to 3 symbols between groups is a gap; of 4 to 6 with a new symbol is not", () => {
		const random = seeded(99);
		const run = (min: number, max: number) => {
			const chars: string[] = [];
			const length = between(random, min, max);
			for (let i = 0; i < length; i++) chars.push(pick(random, SYMBOLS));
			if (min >= 4)
				chars[between(random, 0, length - 1)] = pick(random, NEW_SYMBOLS);
			return chars.join("");
		};
		for (let i = 0; i < 1_000; i++) {
			const short = `roof 555${run(1, 3)}123${run(1, 3)}4567 thanks`;
			expect(masks(short), JSON.stringify(short)).toBe(
				`roof ${NUMBER_MASK} thanks`,
			);
			const long = `roof 555${run(4, 6)}1234 thanks`;
			expect(maskContactData(long), JSON.stringify(long)).toEqual({
				text: long,
				masked: 0,
			});
		}
	});
});

describe("F4: now masked", () => {
	const CASES: readonly (readonly [string, string])[] = [
		["555five1234", NUMBER_MASK],
		["call 555five1234 today", `call ${NUMBER_MASK} today`],
		["five5five1234567", NUMBER_MASK],
		["555one2three45", NUMBER_MASK],
		["five five five o one two three four", NUMBER_MASK],
		["555 o 1234", NUMBER_MASK],
		["five five five nought one two three", NUMBER_MASK],
		["555 nought 1234", NUMBER_MASK],
		["pat%40example.com", EMAIL_MASK],
		["write to pat%40example.com today", `write to ${EMAIL_MASK} today`],
		['"pat smith"@example.com', EMAIL_MASK],
		['write to "pat smith"@example.com today', `write to ${EMAIL_MASK} today`],
		["pat@example\u3002com", EMAIL_MASK],
		["pat@example\uff0ecom", EMAIL_MASK],
		["pat@mail\u3002example\u3002co\u3002uk", EMAIL_MASK],
	];
	for (const [input, expected] of CASES) {
		it(`masks ${JSON.stringify(input)}`, () => {
			expect(maskContactData(input)).toEqual({ text: expected, masked: 1 });
		});
	}
});

describe("F4: KNOWN LIMITS, still not masked (documented, not hidden)", () => {
	const LIMITS: readonly (readonly [string, string])[] = [
		["number words run together", "fivefivefive onetwothreefour"],
		["a spoken email", "pat at example dot com"],
		["a bracketed spoken email", "pat(at)example(dot)com"],
		[
			"a number split by ordinary words",
			"five five five, my number, one two three four",
		],
		[
			"digits split by ordinary words",
			"the code is 555 for the gate and 0123 for the door",
		],
	];
	for (const [label, input] of LIMITS) {
		it(`KNOWN LIMIT: ${label} is not masked`, () => {
			expect(maskContactData(input)).toEqual({ text: input, masked: 0 });
		});
	}
});

describe("F4: RECORDED OVER-MASKING (pinned so a change is a decision)", () => {
	const OVER: readonly (readonly [string, string, string])[] = [
		["an ISO date", "on 2026-11-14", `on ${NUMBER_MASK}`],
		["a written date", "on 12/25/2026", `on ${NUMBER_MASK}`],
		[
			"a large price",
			"about $1,250,000 all in",
			`about $${NUMBER_MASK} all in`,
		],
		["an order number", "order 12345678", `order ${NUMBER_MASK}`],
		[
			"the digits of an IP-literal domain",
			"pat@[198.51.100.25]",
			`pat@[${NUMBER_MASK}]`,
		],
	];
	for (const [label, input, expected] of OVER) {
		it(`OVER-MASKING: ${label}`, () => {
			expect(maskContactData(input)).toEqual({ text: expected, masked: 1 });
		});
	}
});
