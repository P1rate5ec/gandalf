import { describe, expect, test } from "vitest";
import { scrub, scrubText } from "../../../src/services/owner/agent_redact.js";
import {
	scrubKeeping,
	scrubStored,
} from "../../../src/services/owner/sha256_fields.js";
import { renderResult } from "../../../src/tools/owner/registry.js";

/*
 * D-137 (Bobby via CTO), frozen REDs.
 * Invariant 6: a card number never reaches a screen, approval, stored step or log. The owner
 * registry's scrub (CARD_DIGITS) must count digits only after the shared normaliser has stripped
 * every default-ignorable code point, every Cf, every Mn/Me, tag characters (U+E0000-E007F) and
 * Hangul fillers, and folded every Unicode digit (Nd) to ASCII; fail closed. Each class below is
 * inserted between every digit of a published test card, and once mid-card. Once every non-digit
 * is stripped (and any Unicode digit folded), the output must not hold the card.
 */

const CARDS = ["4111111111111111", "5555555555554444"] as const;
const HASH = "a".repeat(64);
const HEAD = JSON.stringify({ status: "ok", data: { payload_sha256: HASH } });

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

/** A Unicode decimal digit's ASCII value (digits come in runs of ten from a zero). */
const DIGIT = /\p{Nd}/u;
function foldDigit(char: string): string {
	const code = char.codePointAt(0) ?? 0;
	let start = code;
	while (start > 0 && DIGIT.test(String.fromCodePoint(start - 1))) start--;
	return String((code - start) % 10);
}
/** Every digit in the output, folded to ASCII, with everything else stripped. */
const digitsOf = (value: unknown): string =>
	[...(typeof value === "string" ? value : JSON.stringify(value))]
		.filter((char) => DIGIT.test(char))
		.map(foldDigit)
		.join("");
/** renderResult fences outside text with a random hex nonce; its digits are not the card's. */
const withoutNonces = (text: string): string =>
	text.replace(/[0-9a-f]{24}/g, "");

const everyDigit = (card: string, sep: string): string => [...card].join(sep);
const midCard = (card: string, sep: string): string =>
	`${card.slice(0, 8)}${sep}${card.slice(8)}`;

/** Every registry scrub path a string can take to the model, a stored step or a log. */
const PATHS: readonly (readonly [string, (text: string) => string])[] = [
	["scrubText", (text) => scrubText(text)],
	["scrub (deep)", (text) => JSON.stringify(scrub({ note: [text] }))],
	[
		"scrubKeeping (a hash kept)",
		(text) => scrubKeeping(`${HASH} ${text}`, new Set([HASH])),
	],
	[
		"scrubStored (a conversation that handed out a hash)",
		(text) =>
			JSON.stringify(
				scrubStored([
					{ role: "tool", content: HEAD },
					{ role: "user", content: text },
				]),
			),
	],
	[
		"renderResult data",
		(text) =>
			renderResult({
				status: "ok",
				data: { payload_sha256: HASH, note: text },
			}),
	],
	[
		"renderResult outside text",
		(text) =>
			withoutNonces(
				renderResult({
					status: "ok",
					data: { payload_sha256: HASH },
					untrusted: [
						{ source: "waiting.body", id: "x", text, max_chars: 600 },
					],
				}),
			),
	],
];

describe("D-137: the registry scrub strips every separator class before counting digits", () => {
	for (const [path, run] of PATHS)
		for (const [name, sep] of SEPARATORS)
			for (const card of CARDS) {
				test(`${path}: ${name} between every digit of ${card}`, () => {
					const out = run(`card ${everyDigit(card, sep)}`);
					expect(digitsOf(out)).not.toContain(card);
				});
				test(`${path}: ${name} once mid-card in ${card}`, () => {
					const out = run(`card ${midCard(card, sep)}`);
					expect(digitsOf(out)).not.toContain(card);
				});
			}
});

const FOLDS: readonly (readonly [string, number])[] = [
	["Arabic-Indic", 0x0660],
	["fullwidth", 0xff10],
	["Devanagari", 0x0966],
];
const fold = (card: string, zero: number): string =>
	[...card].map((d) => String.fromCodePoint(zero + Number(d))).join("");

describe("D-137: non-ASCII decimal digits fold before the registry counts them", () => {
	for (const [path, run] of PATHS)
		for (const [name, zero] of FOLDS)
			for (const card of CARDS)
				test(`${path}: ${name} digits of ${card}`, () => {
					expect(digitsOf(run(`card ${fold(card, zero)}`))).not.toContain(card);
				});
});
