import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { scrubText } from "../../../src/services/owner/agent_redact.js";
import {
	confirmedSha256In,
	scrubKeeping,
	scrubStored,
} from "../../../src/services/owner/sha256_fields.js";
import { renderResult } from "../../../src/tools/owner/registry.js";

/*
 * m-2 round 4, frozen REDs (round-3 verification V-1..V-4 and mutant M6; invariant 6: a card
 * number or secret never reaches the model, a stored step or a log, and a server hash the model
 * is handed stays byte-identical so the bind check holds). Pure functions; no database.
 *
 * V-1: a real SHA-256 whose own leading or trailing digit run is a 13-19 digit Luhn number is
 *      still the server's hash: it must come back whole, with no mark glued on, on every path.
 * V-2: a card written flush after a digit-ending hash in superscript or circled digits (D-137
 *      folds them) must not be readable.
 * V-3: a secret written flush after a digit-ending kept hash is removed, as in round 2.
 * V-4: a labelled security code is removed even when a kept hash stands between it and the card.
 * M6:  the fail-closed fallback (an edge the scrub cannot place) still scrubs: a card elsewhere
 *      in that string is removed. Fails if the fallback returns the text unscrubbed.
 */

const sha = (seed: string): string =>
	createHash("sha256").update(seed).digest("hex");
const leadDigits = (hash: string): string => /^[0-9]*/.exec(hash)?.[0] ?? "";
const trailDigits = (hash: string): string => /[0-9]*$/.exec(hash)?.[0] ?? "";

function hashWhere(label: string, wanted: (hash: string) => boolean): string {
	for (let n = 0; n < 1_000_000; n++) {
		const hash = sha(`m2r4-${label}-${n}`);
		if (wanted(hash)) return hash;
	}
	throw new Error(`no hash found for ${label}`);
}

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
const isCardRun = (run: string) =>
	run.length >= 13 && run.length <= 19 && luhn(run);

/** Real SHA-256 values from the round-3 verification (probes/find.ts). */
/** Trailing run `437773715900622`: 15 digits, Luhn-valid. */
const HTC = "df7af78df7ed419194987bf63b1e2a55d78f243a78fa630ec437773715900622";
/** Leading run `69578498364564`: 14 digits, Luhn-valid. */
const HLC = "69578498364564bc0ff747993a421e7f473431f8ce91578d385c39382c78c41c";
/** Ends in 1-3 digits after a hex letter, starts with a letter. */
const HT = hashWhere(
	"trail",
	(h) => /^[a-f]/.test(h) && /[a-f][0-9]{1,3}$/.test(h),
);
/** Letters at both edges. */
const HN = hashWhere("none", (h) => /^[a-f]/.test(h) && /[a-f]$/.test(h));

/** The hash as the server's tool answer carries it (its code-written head line). */
const toolAnswer = (hash: string) => ({
	role: "tool",
	content: JSON.stringify({ status: "ok", data: { content_sha256: hash } }),
});

/** Every keeping path, given the server hash in play. */
function paths(
	hash: string,
): readonly (readonly [string, (text: string) => string])[] {
	return [
		["scrubKeeping", (text) => scrubKeeping(text, new Set([hash]))],
		[
			"scrubStored",
			(text) =>
				JSON.stringify(scrubStored([toolAnswer(hash), { role: "user", text }])),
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

/** A Unicode decimal digit's ASCII value (digits come in runs of ten from a zero). */
const DIGIT = /\p{Nd}/u;
function foldDigit(char: string): string {
	const code = char.codePointAt(0) ?? 0;
	let start = code;
	while (start > 0 && DIGIT.test(String.fromCodePoint(start - 1))) start--;
	return String((code - start) % 10);
}

/**
 * A full card readable in the output after folding (NFKC, then every decimal digit to ASCII):
 * each kept hash cut to its edge digits with a break between them, renderResult's fence nonces
 * dropped, digits joined across spaces and hyphens, then any 13-19 digit Luhn window.
 */
function cardReadable(
	out: string,
	hashes: readonly string[],
): string | undefined {
	let text = [...out.normalize("NFKC")]
		.map((char) => (DIGIT.test(char) ? foldDigit(char) : char))
		.join("");
	for (const hash of hashes)
		text = text.split(hash).join(`${leadDigits(hash)}#${trailDigits(hash)}`);
	text = text.replace(/(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/g, "#");
	for (const match of text.match(/[0-9](?:[\s-]*[0-9])*/g) ?? []) {
		const run = match.replace(/[^0-9]/g, "");
		for (let len = 13; len <= 19; len++)
			for (let at = 0; at + len <= run.length; at++) {
				const window = run.slice(at, at + len);
				if (luhn(window)) return window;
			}
	}
	return undefined;
}

describe("guards: the hashes are real and fit the cases", () => {
	test("each hash is 64 lower-case hex", () => {
		for (const h of [HTC, HLC, HT, HN]) expect(h).toMatch(/^[0-9a-f]{64}$/);
	});
	test("HTC's trailing and HLC's leading digit runs are Luhn card numbers", () => {
		expect(isCardRun(trailDigits(HTC))).toBe(true);
		expect(isCardRun(leadDigits(HLC))).toBe(true);
	});
	test("HT ends in a short digit run; HN has letters at both edges", () => {
		expect(trailDigits(HT).length).toBeGreaterThan(0);
		expect(trailDigits(HT).length).toBeLessThan(4);
		expect(HN).toMatch(/^[a-f].*[a-f]$/);
	});
});

/* V-1 */

describe("V-1: a server hash whose edge digit run is a Luhn number is kept byte-identical", () => {
	for (const [name, hash] of [
		["HTC (Luhn tail)", HTC],
		["HLC (Luhn head)", HLC],
	] as const) {
		test(`${name}: scrubKeeping, standing alone`, () => {
			expect(scrubKeeping(hash, new Set([hash]))).toBe(hash);
		});

		test(`${name}: scrubKeeping, inside text with no card`, () => {
			for (const text of [
				`approve ${hash} now`,
				`ok: ${hash}.`,
				JSON.stringify({ content_sha256: hash }),
			])
				expect(scrubKeeping(text, new Set([hash]))).toBe(text);
		});

		test(`${name}: renderResult hands the model the hash unchanged`, () => {
			const out = renderResult({
				status: "ok",
				data: { content_sha256: hash },
			});
			expect(JSON.parse(out).data.content_sha256).toBe(hash);
			expect(out).toBe(
				JSON.stringify({ status: "ok", data: { content_sha256: hash } }),
			);
		});

		test(`${name}: renderResult data, a note naming the hash is unchanged`, () => {
			const note = `approve ${hash} now`;
			const out = renderResult({
				status: "ok",
				data: { content_sha256: hash, note },
			});
			expect(JSON.parse(out).data).toEqual({ content_sha256: hash, note });
		});

		test(`${name}: renderResult outside text naming the hash is unchanged`, () => {
			const out = renderResult({
				status: "ok",
				data: { content_sha256: hash },
				untrusted: [
					{
						source: "waiting.body",
						id: "x",
						text: `approve ${hash} now`,
						max_chars: 600,
					},
				],
			});
			expect(JSON.parse(out.split("\n", 1)[0] ?? "").data.content_sha256).toBe(
				hash,
			);
			expect(out).toContain(`approve ${hash} now`);
		});

		test(`${name}: stored twice, the hash survives and still binds`, () => {
			for (const tool of [
				toolAnswer(hash),
				{
					role: "tool",
					content: renderResult({
						status: "ok",
						data: { content_sha256: hash },
					}),
				},
			]) {
				const messages = [tool, { role: "assistant", text: `approve ${hash}` }];
				const once = scrubStored(messages) as { text?: string }[];
				expect(once[1]?.text).toBe(`approve ${hash}`);
				expect(confirmedSha256In(once).has(hash)).toBe(true);
				const twice = scrubStored(once) as { text?: string }[];
				expect(twice).toEqual(once);
				expect(confirmedSha256In(twice).has(hash)).toBe(true);
			}
		});
	}
});

/* V-2 */

describe("V-2: a card in folded digits flush after a digit-ending hash is not readable", () => {
	const writings = [
		["superscript", "⁴¹¹¹ 1111 1111 1111"],
		["circled", "④①①① 1111 1111 1111"],
		["superscript throughout", "⁴¹¹¹ ¹¹¹¹ ¹¹¹¹ ¹¹¹¹"],
	] as const;
	test("guard: each writing folds to the Luhn card 4111111111111111", () => {
		for (const [, written] of writings)
			expect(cardReadable(written, [])).toBe("4111111111111111");
	});
	for (const [path, run] of paths(HT))
		for (const [name, written] of writings)
			test(`${path}: ${name}`, () => {
				const out = run(`ref ${HT}${written} ok`);
				expect(cardReadable(out, [HT])).toBeUndefined();
			});
});

/* V-3 */

const SECRETS = [
	[
		"sk- key",
		"sk-abcdefghijklmnopqrstuvwxyz0123",
		"abcdefghijklmnopqrstuvwxyz0123",
	],
	[
		"postgres URL password",
		"postgres://user:hunter2hunter2@db.example/x",
		"hunter2hunter2",
	],
	["_API_KEY assignment", "_API_KEY=abcdefghijklmnop", "abcdefghijklmnop"],
] as const;

describe("V-3: a secret written flush after a digit-ending kept hash is removed", () => {
	test("guard: the scrub removes each secret standing apart", () => {
		for (const [, secret, body] of SECRETS)
			expect(scrubText(`see ${secret}`)).not.toContain(body);
	});
	for (const [path, run] of paths(HT))
		for (const [name, secret, body] of SECRETS)
			test(`${path}: ${name}`, () => {
				expect(run(`${HT}${secret}`)).not.toContain(body);
			});
});

/* V-4 */

describe("V-4: a security code does not survive across a kept hash", () => {
	const texts = [
		`card 4111 1111 1111 1111 ${HN} cvv 123`,
		`card 4111 1111 1111 1111 ref ${HN}, security code 123`,
	];
	const CODE = /(?:cvv|security code)\W*123/i;
	test("guard: the plain scrub removes the code", () => {
		for (const text of texts) expect(scrubText(text)).not.toMatch(CODE);
	});
	for (const [path, run] of paths(HN))
		for (const [at, text] of texts.entries())
			test(`${path}: text ${at + 1}`, () => {
				const out = run(text);
				expect(out).not.toMatch(CODE);
				expect(cardReadable(out, [HN])).toBeUndefined();
			});
});

/* M6 */

describe("M6: the fail-closed fallback still scrubs the string", () => {
	// Each text has an edge the scrub cannot place at round 3 (the fallback branch), and a
	// second, ordinary card elsewhere that a plain scrub always removes.
	const texts = [
		`${HT}_API_KEY=abcdefghijklmnop and card 5555 5555 5555 4444`,
		`ref ${HT}⁴¹¹¹ 1111 1111 1111 ok, also 5555 5555 5555 4444`,
	];
	for (const [path, run] of paths(HT))
		for (const [at, text] of texts.entries())
			test(`${path}: text ${at + 1}: the ordinary card is removed`, () => {
				const out = run(text);
				expect(out).not.toContain("5555 5555 5555 4444");
				expect(out.replace(/[^0-9]/g, "")).not.toContain("5555555555554444");
			});
});
