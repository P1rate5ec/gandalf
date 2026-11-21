// Sweep C, N1: seeded generators for the card-redaction proofs. Everything is deterministic: one
// 32-bit generator seeded by the test, so a failure names its seed and can be run again.
import type { Group } from "../../../src/domain/safety/redact_card_numbers.js";

/** A small deterministic generator (mulberry32); values in [0, 1). */
export function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function intBelow(random: () => number, bound: number): number {
	return Math.floor(random() * bound);
}

export function pick<T>(random: () => number, items: readonly T[]): T {
	const item = items[intBelow(random, items.length)];
	if (item === undefined) throw new Error("pick: empty list");
	return item;
}

/** The Luhn check, written apart from the module under test (doubling from the right). */
export function luhnValid(digits: string): boolean {
	let sum = 0;
	for (let i = 0; i < digits.length; i++) {
		const digit = Number(digits[digits.length - 1 - i]);
		const doubled = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
		sum += i % 2 === 1 ? doubled : digit;
	}
	return digits.length > 0 && sum % 10 === 0;
}

/** Digits of the given length whose last digit makes them pass the Luhn check. */
export function luhnDigits(random: () => number, length: number): string {
	let body = "";
	for (let i = 0; i < length - 1; i++) body += String(intBelow(random, 10));
	for (let check = 0; check < 10; check++)
		if (luhnValid(`${body}${check}`)) return `${body}${check}`;
	throw new Error("luhnDigits: no check digit");
}

/** Digits from one of several alphabets; the narrow ones make Luhn-valid windows dense. */
export function someDigits(random: () => number, length: number): string {
	const alphabet = pick(random, ["0", "05", "0123456789", "18", "0123456789"]);
	let out = "";
	for (let i = 0; i < length; i++) out += pick(random, alphabet.split(""));
	return out;
}

/** Cuts digits into pieces of 1 to `longest` digits. */
export function cut(
	random: () => number,
	digits: string,
	longest: number,
): string[] {
	const pieces: string[] = [];
	let at = 0;
	while (at < digits.length) {
		const size = 1 + intBelow(random, longest);
		pieces.push(digits.slice(at, at + size));
		at += size;
	}
	return pieces;
}

/** Groups as the redaction builds them, one per piece, at made-up rising positions. */
export function groupsOf(pieces: readonly string[]): Group[] {
	const groups: Group[] = [];
	let at = 0;
	for (const digits of pieces) {
		const end = at + Math.max(1, digits.length);
		groups.push({ start: at, end, digits });
		at = end + 1;
	}
	return groups;
}

/**
 * One run of groups for the span finder: random pieces, with whole Luhn-valid numbers planted
 * among them, now and then a group of many digits, and now and then a group of no digits (the
 * redaction never builds one, but the two implementations must agree on it all the same).
 */
export function randomRun(random: () => number): Group[] {
	const pieces: string[] = [];
	const parts = intBelow(random, 9);
	for (let part = 0; part < parts; part++) {
		const kind = intBelow(random, 10);
		if (kind < 4) {
			const length = 13 + intBelow(random, 7);
			pieces.push(...cut(random, luhnDigits(random, length), 5));
		} else if (kind < 8) {
			const length = 1 + intBelow(random, 30);
			pieces.push(...cut(random, someDigits(random, length), 4));
		} else if (kind === 8) {
			pieces.push(someDigits(random, 20 + intBelow(random, 10)));
		} else pieces.push("");
	}
	return groupsOf(pieces);
}

const DIGIT_WORD_OF: Readonly<Record<string, string>> = {
	"0": "zero",
	"1": "one",
	"2": "two",
	"3": "three",
	"4": "four",
	"5": "five",
	"6": "six",
	"7": "seven",
	"8": "eight",
	"9": "nine",
};

const JOINS = [" ", " ", " ", "-", ".", ", ", "/", " and ", " then ", " dash "];
const FILLERS = [
	" my card is ",
	" call me on ",
	" and the cvv is 123 ",
	" security code 4567 ",
	" 321 is the cvc ",
	" order number ",
	" x ",
	". ",
	"\n",
	" double ",
	" triple ",
	" oh ",
	" so the rest is ",
];

/** One piece of digits as a transcriber might write it: digits, digit words, or full-width digits. */
function written(random: () => number, piece: string): string {
	const style = intBelow(random, 8);
	if (style < 5) return piece;
	if (style === 5)
		return piece
			.split("")
			.map((d) => String.fromCodePoint(0xff10 + Number(d)))
			.join("");
	const words: string[] = [];
	for (let i = 0; i < piece.length; i++) {
		const digit = piece[i] ?? "";
		const word = DIGIT_WORD_OF[digit] ?? digit;
		if (piece[i + 1] === digit && piece[i + 2] === digit && random() < 0.5) {
			words.push(`triple ${word}`);
			i += 2;
		} else if (piece[i + 1] === digit && random() < 0.5) {
			words.push(`double ${word}`);
			i += 1;
		} else words.push(word);
	}
	return words.join(" ");
}

/** One text for the whole redaction: runs of digit groups joined as speech is, with other words. */
export function randomText(random: () => number): string {
	let text = "";
	const parts = 1 + intBelow(random, 8);
	for (let part = 0; part < parts; part++) {
		const kind = intBelow(random, 10);
		if (kind < 4) {
			const digits = luhnDigits(random, 13 + intBelow(random, 7));
			text += cut(random, digits, 5)
				.map((piece) => written(random, piece))
				.join(pick(random, JOINS));
		} else if (kind < 8) {
			const digits = someDigits(random, 1 + intBelow(random, 40));
			const pieces = cut(random, digits, 4).map((p) => written(random, p));
			for (const piece of pieces) text += piece + pick(random, JOINS);
		} else text += pick(random, FILLERS);
		if (random() < 0.4) text += pick(random, [...JOINS, ...FILLERS]);
	}
	return text;
}
