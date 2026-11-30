import { describe, expect, test } from "vitest";
import {
	CardScreen,
	normalizeSpokenText,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";

/*
 * D-137 (Bobby via CTO), frozen REDs.
 * Invariant 6: a card number never reaches a screen, approval, stored step or log. Before any
 * digit is counted the shared normaliser must strip every default-ignorable code point, every
 * Cf, every Mn/Me, tag characters (U+E0000-E007F) and Hangul fillers, and fold every Unicode
 * digit (Nd) to ASCII; fail closed. Each class below is inserted between every digit of a
 * published test card, and once mid-card; once non-digits are stripped from the output, no
 * 13-19 digit Luhn run may survive and the card must be masked.
 */

const MARK = "[card number removed]";
const CARDS = ["4111111111111111", "5555555555554444"] as const;

const SEPARATORS: readonly (readonly [string, string])[] = [
	["U+034F combining grapheme joiner", "͏"],
	["U+206A inhibit symmetric swapping", "⁪"],
	["U+206B activate symmetric swapping", "⁫"],
	["U+206C inhibit Arabic form shaping", "⁬"],
	["U+206D activate Arabic form shaping", "⁭"],
	["U+206E national digit shapes", "⁮"],
	["U+206F nominal digit shapes", "⁯"],
	["Mn U+0301 combining acute", "́"],
	["Me U+20DD combining enclosing circle", "⃝"],
	["tag character U+E0031", "\u{E0031}"],
	["Hangul filler U+3164", "ㅤ"],
	["Cf U+2063 invisible separator", "⁣"],
];

function luhn(digits: string): boolean {
	let sum = 0;
	for (let i = 0; i < digits.length; i++) {
		let d = Number(digits[digits.length - 1 - i]);
		if (i % 2 === 1) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
	}
	return sum % 10 === 0;
}

/** Every 13-19 digit Luhn-valid run in the text's digits once non-digits are stripped. */
function luhnRuns(text: string): string[] {
	const digits = normalizeSpokenText(text).replace(/\D/g, "");
	const found: string[] = [];
	for (let len = 13; len <= 19; len++)
		for (let i = 0; i + len <= digits.length; i++) {
			const run = digits.slice(i, i + len);
			if (luhn(run)) found.push(run);
		}
	return found;
}

/** Same check on raw ASCII digits only (no folding): what a log reader would see. */
function asciiHoldsCard(text: string, card: string): boolean {
	return text.replace(/[^0-9]/g, "").includes(card);
}

const everyDigit = (card: string, sep: string): string => [...card].join(sep);
const midCard = (card: string, sep: string): string =>
	`${card.slice(0, 8)}${sep}${card.slice(8)}`;

function speechPath(said: string): string {
	return new CardScreen().push(0, said, "speech").text;
}

describe("D-137: redactCardNumbers strips every separator class before counting digits", () => {
	for (const [name, sep] of SEPARATORS)
		for (const card of CARDS) {
			test(`${name} between every digit of ${card}`, () => {
				const out = redactCardNumbers(
					`my card number is ${everyDigit(card, sep)}`,
				).text;
				expect(luhnRuns(out)).toEqual([]);
				expect(asciiHoldsCard(out, card)).toBe(false);
				expect(out).toContain(MARK);
			});
			test(`${name} once mid-card in ${card}`, () => {
				const out = redactCardNumbers(
					`my card number is ${midCard(card, sep)}`,
				).text;
				expect(luhnRuns(out)).toEqual([]);
				expect(asciiHoldsCard(out, card)).toBe(false);
				expect(out).toContain(MARK);
			});
		}
});

describe("D-137: the caller's speech input (CardScreen) strips every separator class", () => {
	for (const [name, sep] of SEPARATORS)
		for (const card of CARDS) {
			test(`${name} between every digit of ${card}`, () => {
				const out = speechPath(`my card number is ${everyDigit(card, sep)}`);
				expect(luhnRuns(out)).toEqual([]);
				expect(asciiHoldsCard(out, card)).toBe(false);
				expect(out).toContain(MARK);
			});
			test(`${name} once mid-card in ${card}`, () => {
				const out = speechPath(`my card number is ${midCard(card, sep)}`);
				expect(luhnRuns(out)).toEqual([]);
				expect(asciiHoldsCard(out, card)).toBe(false);
				expect(out).toContain(MARK);
			});
		}
});

/** Non-ASCII Nd digits: fold to ASCII before counting (guard where already folded). */
const FOLDS: readonly (readonly [string, number])[] = [
	["Arabic-Indic", 0x0660],
	["fullwidth", 0xff10],
	["Devanagari", 0x0966],
];
const fold = (card: string, zero: number): string =>
	[...card].map((d) => String.fromCodePoint(zero + Number(d))).join("");

describe("D-137: non-ASCII decimal digits fold before counting", () => {
	for (const [name, zero] of FOLDS)
		for (const card of CARDS) {
			test(`${name} digits of ${card} (redactCardNumbers)`, () => {
				const out = redactCardNumbers(
					`my card number is ${fold(card, zero)}`,
				).text;
				expect(luhnRuns(out)).toEqual([]);
				expect(out).toContain(MARK);
			});
			test(`${name} digits of ${card} (speech input)`, () => {
				const out = speechPath(`my card number is ${fold(card, zero)}`);
				expect(luhnRuns(out)).toEqual([]);
				expect(out).toContain(MARK);
			});
		}
});
