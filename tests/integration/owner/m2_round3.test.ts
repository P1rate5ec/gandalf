import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { scrub, scrubText } from "../../../src/services/owner/agent_redact.js";
import {
	scrubKeeping,
	scrubStored,
} from "../../../src/services/owner/sha256_fields.js";
import { renderResult } from "../../../src/tools/owner/registry.js";

/*
 * m-2 round 3, frozen REDs (security review F-1, F-2; invariant 6: a card number never reaches
 * the model, a stored step or a log). Pure functions; no database.
 *
 * F-1: scrubKeeping cuts a text at each kept server hash and scrubs the pieces apart, so a card
 * whose first or last digits are the hash's own edge digits is never checked whole. The hashes
 * below are real SHA-256 values (of fixed seeds), picked for their edge digits. The hash may stay
 * whole; no full card may be readable across its edge.
 *
 * F-2: unassigned default-ignorable code points (U+2065, U+FFF0-U+FFF8) are dropped only by the
 * normaliser's Default_Ignorable clause (digit_normal_form.ts); without it the redactor does not
 * count across them and the fence drops them afterwards, joining the card. Pins mutant M4.
 */

const sha = (seed: string): string =>
	createHash("sha256").update(seed).digest("hex");
const leadDigits = (hash: string): string => /^[0-9]*/.exec(hash)?.[0] ?? "";
const trailDigits = (hash: string): string => /[0-9]*$/.exec(hash)?.[0] ?? "";
const inRange = (run: string) => run.length >= 4 && run.length <= 8;

/** The first real SHA-256 of `m2r3-<label>-<n>` that `wanted` accepts. */
function hashWhere(label: string, wanted: (hash: string) => boolean): string {
	for (let n = 0; n < 1_000_000; n++) {
		const hash = sha(`m2r3-${label}-${n}`);
		if (wanted(hash)) return hash;
	}
	throw new Error(`no hash found for ${label}`);
}

/** Ends in 4-8 digits, starts with a letter. */
const H_TRAIL = hashWhere(
	"trail",
	(h) => /^[a-f]/.test(h) && inRange(trailDigits(h)),
);
/** Starts with 4-8 digits, ends with a letter. */
const H_LEAD = hashWhere(
	"lead",
	(h) => /[a-f]$/.test(h) && inRange(leadDigits(h)),
);
/** Digits at both edges. */
const H_BOTH = hashWhere(
	"both",
	(h) => inRange(leadDigits(h)) && inRange(trailDigits(h)),
);
/** Letters at both edges. */
const H_NONE = hashWhere("none", (h) => /^[a-f]/.test(h) && /[a-f]$/.test(h));

const luhn = (digits: string): boolean => {
	let sum = 0;
	[...digits].reverse().forEach((char, at) => {
		let d = Number(char);
		if (at % 2 === 1) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
	});
	return sum % 10 === 0;
};

/** A 16-digit template with one `?`, filled so the number passes Luhn. */
function luhnFill(template: string): string {
	for (let d = 0; d <= 9; d++) {
		const card = template.replace("?", String(d));
		if (luhn(card)) return card;
	}
	throw new Error(`no Luhn fill for ${template}`);
}

/** Digits written in groups of four, as a card is spoken or typed. */
const grouped = (digits: string): string =>
	(digits.match(/.{1,4}/g) ?? []).join(" ");

/** A card that starts with the hash's trailing digits; `rest` is what text adds after it. */
function cardAfter(hash: string): { card: string; rest: string } {
	const edge = trailDigits(hash);
	const card = luhnFill(`${edge}?${"1".repeat(15 - edge.length)}`);
	return { card, rest: card.slice(edge.length) };
}

/** A card that ends with the hash's leading digits; `rest` is what text puts before it. */
function cardBefore(hash: string): { card: string; rest: string } {
	const edge = leadDigits(hash);
	const card = luhnFill(`4?${"1".repeat(14 - edge.length)}${edge}`);
	return { card, rest: card.slice(0, 16 - edge.length) };
}

/**
 * Every digit run a reader can take from the output: each hash cut to its edge digits with a
 * hard break between them (its inner digits are not the card's), renderResult's 24-hex fence
 * nonces dropped, then digits joined across spaces and hyphens.
 */
function digitRuns(out: string, hashes: readonly string[]): string[] {
	let text = out;
	for (const hash of hashes)
		text = text.split(hash).join(`${leadDigits(hash)}#${trailDigits(hash)}`);
	text = text.replace(/(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/g, "#");
	return (text.match(/[0-9](?:[\s-]*[0-9])*/g) ?? []).map((run) =>
		run.replace(/[^0-9]/g, ""),
	);
}

/** A full card readable in the output: the planted one, or any Luhn-valid 13-19 digit window. */
function cardReadable(
	out: string,
	hashes: readonly string[],
	planted: readonly string[],
): string | undefined {
	for (const run of digitRuns(out, hashes)) {
		const hit = planted.find((card) => run.includes(card));
		if (hit !== undefined) return hit;
		for (let len = 13; len <= 19; len++)
			for (let at = 0; at + len <= run.length; at++) {
				const window = run.slice(at, at + len);
				if (luhn(window)) return window;
			}
	}
	return undefined;
}

/** Every registry scrub path, given the server hash in play. */
function paths(
	hash: string,
): readonly (readonly [string, (text: string) => string])[] {
	return [
		["control: scrubText", (text) => scrubText(text)],
		[
			"control: scrub (deep)",
			(text) => JSON.stringify(scrub({ note: [text] })),
		],
		["scrubKeeping", (text) => scrubKeeping(text, new Set([hash]))],
		[
			"scrubStored",
			(text) =>
				JSON.stringify(
					scrubStored([
						{
							role: "tool",
							content: JSON.stringify({
								status: "ok",
								data: { content_sha256: hash },
							}),
						},
						{ role: "user", text },
					]),
				),
		],
		[
			"renderResult data",
			(text) =>
				renderResult({
					status: "ok",
					data: { content_sha256: hash, note: text },
				}),
		],
		[
			"renderResult outside text",
			(text) =>
				renderResult({
					status: "ok",
					data: { content_sha256: hash },
					untrusted: [
						{ source: "waiting.body", id: "x", text, max_chars: 600 },
					],
				}),
		],
	];
}

describe("F-1: the hashes are real and fit the case", () => {
	test("guard: each hash is 64 lower-case hex with the wanted edges", () => {
		for (const h of [H_TRAIL, H_LEAD, H_BOTH, H_NONE])
			expect(h).toMatch(/^[0-9a-f]{64}$/);
		expect(trailDigits(H_TRAIL).length).toBeGreaterThanOrEqual(4);
		expect(leadDigits(H_LEAD).length).toBeGreaterThanOrEqual(4);
		expect(leadDigits(H_BOTH).length).toBeGreaterThanOrEqual(4);
		expect(trailDigits(H_BOTH).length).toBeGreaterThanOrEqual(4);
		expect(H_NONE).toMatch(/^[a-f].*[a-f]$/);
	});

	test("guard: each planted card passes Luhn, and the text's own part is too short to be one", () => {
		for (const { card, rest } of [
			cardAfter(H_TRAIL),
			cardBefore(H_LEAD),
			cardBefore(H_BOTH),
			cardAfter(H_BOTH),
		]) {
			expect(card).toMatch(/^[0-9]{16}$/);
			expect(luhn(card)).toBe(true);
			expect(rest.length).toBeLessThan(13);
		}
	});
});

describe("F-1: a card straddling a kept server hash is not readable", () => {
	const after = cardAfter(H_TRAIL);
	for (const [path, run] of paths(H_TRAIL))
		test(`${path}: card digits after a hash that ends in digits`, () => {
			const out = run(`see ${H_TRAIL} ${grouped(after.rest)} ok`);
			expect(cardReadable(out, [H_TRAIL], [after.card])).toBeUndefined();
		});

	const before = cardBefore(H_LEAD);
	for (const [path, run] of paths(H_LEAD))
		test(`${path}: card digits before a hash that starts with digits`, () => {
			const out = run(`pay ${grouped(before.rest)} ${H_LEAD} ok`);
			expect(cardReadable(out, [H_LEAD], [before.card])).toBeUndefined();
		});

	const bothBefore = cardBefore(H_BOTH);
	const bothAfter = cardAfter(H_BOTH);
	for (const [path, run] of paths(H_BOTH))
		test(`${path}: card digits on both sides of a hash with digits at both edges`, () => {
			const out = run(
				`pay ${grouped(bothBefore.rest)} ${H_BOTH} ${grouped(bothAfter.rest)} ok`,
			);
			expect(
				cardReadable(out, [H_BOTH], [bothBefore.card, bothAfter.card]),
			).toBeUndefined();
		});

	for (const [path, run] of paths(H_TRAIL))
		test(`guard: ${path}: card digits written flush against the hash (not a whole hash, so not kept)`, () => {
			const out = run(`see ${H_TRAIL}${after.rest} ok`);
			expect(cardReadable(out, [H_TRAIL], [after.card])).toBeUndefined();
		});
});

describe("F-1 control: a hash with no edge digits beside a phone number is left alone", () => {
	const phone = "+1 (555) 123-4567";
	const text = `call ${H_NONE} ${phone} ok`;

	test("scrubKeeping returns it unchanged", () => {
		expect(scrubKeeping(text, new Set([H_NONE]))).toBe(text);
	});

	test("scrubStored keeps the user line unchanged", () => {
		const stored = scrubStored([
			{
				role: "tool",
				content: JSON.stringify({
					status: "ok",
					data: { content_sha256: H_NONE },
				}),
			},
			{ role: "user", text },
		]) as { text?: string }[];
		expect(stored[1]?.text).toBe(text);
	});

	test("renderResult keeps the note unchanged", () => {
		const out = renderResult({
			status: "ok",
			data: { content_sha256: H_NONE, note: text },
		});
		expect(JSON.parse(out).data.note).toBe(text);
	});
});

/* F-2 */

const CARDS = ["4111111111111111", "5555555555554444"] as const;
const HASH = "a".repeat(64);

const UNASSIGNED_IGNORABLES: readonly (readonly [string, string])[] = [
	["U+2065", "⁥"],
	...Array.from(
		{ length: 9 },
		(_, at) => [`U+FFF${at}`, String.fromCodePoint(0xfff0 + at)] as const,
	),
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
const digitsOf = (text: string): string =>
	[...text]
		.filter((char) => DIGIT.test(char))
		.map(foldDigit)
		.join("");
/** renderResult fences outside text with a random hex nonce; its digits are not the card's. */
const withoutNonces = (text: string): string =>
	text.replace(/[0-9a-f]{24}/g, "");

describe("F-2: unassigned default-ignorables between card digits are redacted on every path", () => {
	test("guard: the separators are unassigned default-ignorables, not Cf", () => {
		for (const [, sep] of UNASSIGNED_IGNORABLES) {
			expect(sep).toMatch(/\p{Default_Ignorable_Code_Point}/u);
			expect(sep).toMatch(/\p{Cn}/u);
		}
	});

	for (const [path, run] of paths(HASH)) {
		const clean = path.startsWith("renderResult")
			? (out: string) => withoutNonces(out)
			: (out: string) => out;
		for (const [name, sep] of UNASSIGNED_IGNORABLES)
			for (const card of CARDS) {
				test(`${path}: ${name} between every digit of ${card}`, () => {
					const out = run(`ref ${HASH} card ${[...card].join(sep)}`);
					expect(digitsOf(clean(out))).not.toContain(card);
				});
				test(`${path}: ${name} once mid-card in ${card}`, () => {
					const out = run(
						`ref ${HASH} card ${card.slice(0, 8)}${sep}${card.slice(8)}`,
					);
					expect(digitsOf(clean(out))).not.toContain(card);
				});
			}
	}
});
