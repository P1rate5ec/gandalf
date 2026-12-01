import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { auditEvents, toolInvocations } from "../../../src/db/schema.js";
import * as normalForm from "../../../src/domain/safety/digit_normal_form.js";
import { cleanText } from "../../../src/services/resale/common.js";
import { redactedCapture } from "../../../src/services/spool_capture.js";
import {
	claimInvocation,
	completeInvocation,
	redactDeep,
	redactDeepCounting,
} from "../../../src/services/tool_invocations.js";
import { withoutCards } from "../../../src/services/website/submissions.js";
import { CallHarness } from "./harness.js";

/*
 * D-150 (coordinator, from the D137-REDEEP review F1), frozen REDs: the digit normal form is for
 * DETECTION only. Redaction finds card spans (and security codes) in the normal text, maps each
 * span back to the smallest original range covering it (the invisibles and marks inside the span
 * included), and replaces only that range in the ORIGINAL text. Every character outside a
 * redacted range is kept byte-identical (invariant 6 plus data integrity). Paths: redactDeep /
 * redactDeepCounting, the stored tool_invocations row (direct and through the public registry),
 * website withoutCards, resale cleanText, spool redactedCapture.
 *
 * The shared map function (src/domain/safety/digit_normal_form.ts), specified here:
 *
 *   digitNormalFormMapped(text: unknown):
 *     | { ok: true; text: string; origin: ReadonlyArray<readonly [number, number]> }
 *     | { ok: false }
 *
 *   - `text` is exactly digitNormalForm(text).text; not a string (or the steps fail): { ok: false }.
 *   - origin.length === text.length: one entry per UTF-16 code unit of the normal text.
 *   - origin[i] = [start, end): the half-open UTF-16 range of the ORIGINAL input that normal
 *     code unit i came from; 0 <= start < end <= input.length, never inside a surrogate pair.
 *     Both code units of an astral normal character carry the same range; characters NFC joins
 *     ("e" + U+0301 -> "é", Hangul jamo) carry the whole joined range; NEL -> LF keeps NEL's range.
 *   - Consecutive entries are equal (one original cluster) or ordered and disjoint
 *     (origin[i][1] <= origin[i+1][0]): non-decreasing, never overlapping.
 *   - A normal span [a, b) maps back to input.slice(origin[a][0], origin[b-1][1]); that slice
 *     put in the normal form is exactly text.slice(a, b) (so the removed characters inside the
 *     span are inside the range), and every original character outside every range is one the
 *     normal form removes.
 *
 * Cleaning steps that are not redaction stay as they were before D-137: resale cleanText still
 * turns every \p{C} but \n and \t into a space and trims (RESALE_STORES below copies that step).
 */

const C = "[card number removed]";
const S = "[security code removed]";
const CARDS = ["4111111111111111", "5555555555554444"] as const;

// ---------------------------------------------------------------- the map function

type Mapped =
	| {
			readonly ok: true;
			readonly text: string;
			readonly origin: ReadonlyArray<readonly [number, number]>;
	  }
	| { readonly ok: false };

/** D-150's shared map function, looked up at test time so each test is red on its own. */
function mapped(input: unknown): Mapped {
	const fn = (normalForm as unknown as Record<string, unknown>)
		.digitNormalFormMapped;
	if (typeof fn !== "function")
		throw new Error(
			"D-150: digitNormalFormMapped is not exported from src/domain/safety/digit_normal_form.ts",
		);
	return fn(input) as Mapped;
}

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;
/** True when `index` falls between the two halves of a surrogate pair. */
const splitsPair = (text: string, index: number): boolean =>
	index > 0 &&
	index < text.length &&
	isHigh(text.charCodeAt(index - 1)) &&
	isLow(text.charCodeAt(index));

const normalOf = (text: string): string => {
	const out = normalForm.digitNormalForm(text);
	if (!out.ok) throw new Error("digitNormalForm refused a string");
	return out.text;
};

/** Every property D-150 asks of the map, on one input. */
function expectSoundMap(input: string): void {
	const m = mapped(input);
	expect(m.ok, JSON.stringify(input)).toBe(true);
	if (!m.ok) return;
	expect(m.text).toBe(normalOf(input));
	expect(m.origin.length).toBe(m.text.length);

	// Every normal index maps to a valid original range; ranges are non-decreasing.
	let previous: readonly [number, number] | undefined;
	for (const [index, range] of m.origin.entries()) {
		const [start, end] = range;
		const where = `${JSON.stringify(input)} at ${index}`;
		expect(Number.isInteger(start) && Number.isInteger(end), where).toBe(true);
		expect(start >= 0 && start < end && end <= input.length, where).toBe(true);
		expect(splitsPair(input, start) || splitsPair(input, end), where).toBe(
			false,
		);
		if (previous !== undefined) {
			const same = previous[0] === start && previous[1] === end;
			expect(same || previous[1] <= start, where).toBe(true);
			expect(start >= previous[0] && end >= previous[1], where).toBe(true);
		}
		previous = range;
	}

	// Cluster boundaries: where the range changes.
	const bounds: number[] = [0];
	for (let i = 1; i < m.origin.length; i++) {
		const a = m.origin[i - 1];
		const b = m.origin[i];
		if (a !== undefined && b !== undefined && (a[0] !== b[0] || a[1] !== b[1]))
			bounds.push(i);
	}
	if (m.text.length > 0) bounds.push(m.text.length);

	// Mapping a span back covers exactly the original characters.
	for (let x = 0; x < bounds.length; x++)
		for (let y = x + 1; y < bounds.length; y++) {
			const a = bounds[x] ?? 0;
			const b = bounds[y] ?? 0;
			const start = m.origin[a]?.[0] ?? -1;
			const end = m.origin[b - 1]?.[1] ?? -1;
			expect(
				normalOf(input.slice(start, end)),
				`${JSON.stringify(input)} span ${a}..${b}`,
			).toBe(m.text.slice(a, b));
		}

	// What no range covers is only what the normal form removes.
	let cursor = 0;
	for (const [start, end] of m.origin) {
		if (start >= cursor) {
			expect(normalOf(input.slice(cursor, start)), JSON.stringify(input)).toBe(
				"",
			);
		}
		cursor = Math.max(cursor, end);
	}
	expect(normalOf(input.slice(cursor)), JSON.stringify(input)).toBe("");
}

// ---------------------------------------------------------------- inputs

/** D-137's separator classes (d137_tool_invocations.test.ts), plus the common invisibles. */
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
	["unassigned default-ignorable U+2065", "\u{2065}"],
	["unassigned default-ignorable U+FFF0", "\u{FFF0}"],
	["unassigned default-ignorable U+FFF8", "\u{FFF8}"],
	["unassigned default-ignorable U+E0080", "\u{E0080}"],
	["U+200B zero width space", "​"],
	["U+200D zero width joiner", "‍"],
	["U+200F right-to-left mark", "‏"],
	["U+00AD soft hyphen", "­"],
	["U+FE0F variation selector 16", "️"],
];

/** Non-ASCII decimal digit scripts, by the code point of their zero. */
const SCRIPTS: readonly (readonly [string, number])[] = [
	["fullwidth", 0xff10],
	["Arabic-Indic", 0x0660],
	["Extended Arabic-Indic", 0x06f0],
	["Devanagari", 0x0966],
	["Bengali", 0x09e6],
	["mathematical bold (𝟏)", 0x1d7ce],
];

const everyDigit = (card: string, sep: string): string => [...card].join(sep);
const grouped = (card: string, sep: string): string =>
	(card.match(/.{1,4}/g) ?? []).map((g) => [...g].join(sep)).join(" ");
const inScript = (card: string, zero: number): string =>
	[...card].map((d) => String.fromCodePoint(zero + Number(d))).join("");

/** Text with no card: every path gives it back byte-identical. */
const PRESERVED: readonly (readonly [string, string])[] = [
	["Hindi", "मेरा नाम शर्मा है"],
	["Arabic with harakat", "مُحَمَّد"],
	["Hebrew with niqqud", "שָׁלוֹם"],
	["Thai", "สวัสดีครับ"],
	["heart with VS16", "❤️"],
	["family ZWJ sequence", "👨‍👩‍👧"],
	["right-to-left marks", "‏مرحبا‏ order 42"],
	["isolates and embeddings", "⁧שָׁלוֹם⁩ and ‫עברית‬"],
	["soft hyphen in a word", "con­struction"],
	["Arabic-Indic digits in a phone number", "اتصل بي على ٠٤١٦٥٥٥٠١٠١"],
	["Extended Arabic-Indic digits in a phone number", "شماره من ۰۹۱۲۳۴۵۶۷۸۹"],
	["Devanagari house number", "मकान नं. ४२"],
	["decomposed accents (NFC would join them)", "Café Renée"],
	["Hangul jamo (NFC would join them)", "각"],
	["Korean", "안녕하세요"],
	["keycap digit", "press 1️⃣ for sales"],
	["skin tone and flag", "👍🏽 🇨🇦"],
	["tag-sequence flag", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"],
	["NEL line break", "line one\u0085line two"],
	["compatibility characters (NFKC would change them)", "ﬁle №5 ＡＢＣ ½ – x²"],
	["fullwidth digits in a phone number", "電話 ０３－１２３４－５６７８"],
];

/** Text with a card: only the card (and a labelled security code) is replaced. */
const MIXED: readonly (readonly [string, string, string])[] = [
	[
		"Hindi around a spaced card",
		"मेरा कार्ड 4111 1111 1111 1111 है",
		`मेरा कार्ड ${C} है`,
	],
	[
		"Hindi around a card in Devanagari digits",
		"कार्ड ४१११ ११११ ११११ ११११ धन्यवाद",
		`कार्ड ${C} धन्यवाद`,
	],
	[
		"Arabic with harakat and an Arabic-Indic phone",
		"مُحَمَّد ٠٤١٦٥٥٥٠١٠١ card 5555 5555 5555 4444 شكرا",
		`مُحَمَّد ٠٤١٦٥٥٥٠١٠١ card ${C} شكرا`,
	],
	["Hebrew with niqqud", "שָׁלוֹם 4111111111111111 שָׁלוֹם", `שָׁלוֹם ${C} שָׁלוֹם`],
	["Thai", "สวัสดีครับ 4111-1111-1111-1111 ครับ", `สวัสดีครับ ${C} ครับ`],
	[
		"emoji",
		"❤️ 👨‍👩‍👧 card 4111 1111 1111 1111 👍🏽",
		`❤️ 👨‍👩‍👧 card ${C} 👍🏽`,
	],
	[
		"right-to-left marks and a soft hyphen",
		"‏con­struction‏ 4111 1111 1111 1111 ⁧שָׁלוֹם⁩",
		`‏con­struction‏ ${C} ⁧שָׁלוֹם⁩`,
	],
	[
		"compatibility characters the redactor's NFKC would change",
		"ﬁle №5 ＡＢＣ – card 4111 1111 1111 1111 thanks, ½ off",
		`ﬁle №5 ＡＢＣ – card ${C} thanks, ½ off`,
	],
	[
		"decomposed accents",
		"Renée card 4111 1111 1111 1111 café",
		`Renée card ${C} café`,
	],
	[
		"two cards in Hindi",
		"पहला 4111 1111 1111 1111 और दूसरा 5555 5555 5555 4444 बस",
		`पहला ${C} और दूसरा ${C} बस`,
	],
	[
		"a card and a security code in Devanagari digits",
		"मेरा कार्ड 4111 1111 1111 1111 है, cvv १२३",
		`मेरा कार्ड ${C} है, cvv ${S}`,
	],
	[
		"a card in superscript digits (found by NFKC)",
		"मेरा card ⁴¹¹¹ ¹¹¹¹ ¹¹¹¹ ¹¹¹¹ ok",
		`मेरा card ${C} ok`,
	],
];

/** A card with a D-137 separator inside it, in text that the normal form would damage. */
const BEFORE = "मेरा कार्ड ";
const AFTER = " है ❤️ 👨‍👩‍👧";
const HIDDEN: readonly (readonly [string, string, string])[] = [
	...SEPARATORS.flatMap(([name, sep]) =>
		CARDS.flatMap((card) => [
			[
				`${name} between every digit, ${card}`,
				`${BEFORE}${everyDigit(card, sep)}${AFTER}`,
				`${BEFORE}${C}${AFTER}`,
			] as const,
			[
				`${name} inside spaced groups, ${card}`,
				`${BEFORE}${grouped(card, sep)}${AFTER}`,
				`${BEFORE}${C}${AFTER}`,
			] as const,
		]),
	),
	...SCRIPTS.flatMap(([name, zero]) =>
		CARDS.flatMap((card) => [
			[
				`${name} digits, ${card}`,
				`${BEFORE}${inScript(card, zero)}${AFTER}`,
				`${BEFORE}${C}${AFTER}`,
			] as const,
			[
				`${name} digits with U+034F between them, ${card}`,
				`${BEFORE}${everyDigit(inScript(card, zero), "͏")}${AFTER}`,
				`${BEFORE}${C}${AFTER}`,
			] as const,
		]),
	),
];

/** Resale cleanText's own step after redaction (unchanged by D-137 and D-150). */
const RESALE_STORES = (text: string): string | null => {
	const out = text.replace(/[^\P{C}\n\t]/gu, " ").trim();
	return out === "" ? null : out;
};

function spoolRecord(text: string): SpoolRecord {
	return {
		spool_id: "0b8f6a4e-3c1d-4e2a-9f7b-1a2b3c4d5e6f",
		recorded_at: "2026-11-30T14:05:00.000Z",
		call: {
			provider: "sim",
			provider_call_id: "call-1",
			from_e164: "+14165550101",
			to_e164: null,
		},
		captured: {
			name: text,
			phone: "+1 416 555 0101",
			address: text,
			need_summary: text,
		},
		turns: [],
		reason: "db_down",
	} as SpoolRecord;
}

/** Every in-memory path, one input, one expected stored text. */
function expectEveryPath(input: string, expected: string): void {
	expect(redactDeep(input), "redactDeep").toBe(expected);
	expect(redactDeep({ a: [{ b: input }] }), "redactDeep nested").toEqual({
		a: [{ b: expected }],
	});
	expect(redactDeepCounting(input).value, "redactDeepCounting").toBe(expected);
	expect(withoutCards(input), "website withoutCards").toBe(expected);
	expect(cleanText(input, 2000), "resale cleanText").toBe(
		RESALE_STORES(expected),
	);
	const captured = redactedCapture(spoolRecord(input));
	expect(captured.name, "spool name").toBe(expected);
	expect(captured.address, "spool address").toBe(expected);
	expect(captured.need_summary, "spool need_summary").toBe(expected);
	expect(captured.phone, "spool phone").toBe("+1 416 555 0101");
}

// ---------------------------------------------------------------- unit: the map

describe("D-150: digitNormalFormMapped maps every normal index to its original range", () => {
	test("not a string: not ok (fail closed)", () => {
		for (const value of [42, null, undefined, {}, ["4111"], true])
			expect(mapped(value), String(value)).toEqual({ ok: false });
	});

	test("pinned maps", () => {
		const cases: readonly (readonly [
			string,
			string,
			ReadonlyArray<readonly [number, number]>,
		])[] = [
			["", "", []],
			["​", "", []],
			[
				"abc",
				"abc",
				[
					[0, 1],
					[1, 2],
					[2, 3],
				],
			],
			[
				"4͏1",
				"41",
				[
					[0, 1],
					[2, 3],
				],
			],
			[
				"Café!",
				"Café!",
				[
					[0, 1],
					[1, 2],
					[2, 3],
					[3, 5],
					[5, 6],
				],
			],
			[
				"मेरा",
				"मरा",
				[
					[0, 1],
					[2, 3],
					[3, 4],
				],
			],
			[
				"\u{1D7CF}2",
				"12",
				[
					[0, 2],
					[2, 3],
				],
			],
			[
				"०१",
				"01",
				[
					[0, 1],
					[1, 2],
				],
			],
			[
				"a\u0085b",
				"a\nb",
				[
					[0, 1],
					[1, 2],
					[2, 3],
				],
			],
			[
				"👍",
				"👍",
				[
					[0, 2],
					[0, 2],
				],
			],
			["가", "가", [[0, 2]]],
			[
				"x​4͏1​y",
				"x41y",
				[
					[0, 1],
					[2, 3],
					[4, 5],
					[6, 7],
				],
			],
		];
		for (const [input, text, origin] of cases)
			expect(mapped(input), JSON.stringify(input)).toEqual({
				ok: true,
				text,
				origin,
			});
	});

	test("a card span maps back to the smallest original range: inner invisibles in, outer ones out", () => {
		const input = "x​4͏111 1111 1111 111‍1​y";
		const m = mapped(input);
		if (!m.ok) throw new Error("not ok");
		const a = m.text.indexOf("4");
		const b = m.text.lastIndexOf("1") + 1;
		const start = m.origin[a]?.[0];
		const end = m.origin[b - 1]?.[1];
		expect(input.slice(start, end)).toBe("4͏111 1111 1111 111‍1");
	});

	const corpus: readonly string[] = [
		...PRESERVED.map(([, text]) => text),
		...MIXED.map(([, input]) => input),
		...HIDDEN.map(([, input]) => input),
		"\uD800 lone high and lone low \uDC00 surrogates",
		"controls \u0001\u0007\u001B[31m and DEL \u007F, tab\tand CRLF\r\n",
		"Å ohm Ω and क़ (NFC singletons and an exclusion)",
		"e​́ e͏́ á̂",
	];
	test(`every normal index maps to a valid original range, non-decreasing, spans map back exactly (${corpus.length} inputs)`, () => {
		for (const input of corpus) expectSoundMap(input);
	});
});

// ---------------------------------------------------------------- in-memory paths

describe("D-150 preservation: text with no card comes back byte-identical", () => {
	for (const [name, text] of PRESERVED)
		test(name, () => {
			expectEveryPath(text, text);
			expect(redactDeepCounting(text)).toEqual({ value: text, redactions: 0 });
		});
});

describe("D-150 mixed: only the card's range is replaced; every other character is kept", () => {
	for (const [name, input, expected] of MIXED)
		test(name, () => expectEveryPath(input, expected));
});

describe("D-150: a card with invisibles or marks inside it is removed whole; the text around it is kept", () => {
	for (const [name, input, expected] of HIDDEN)
		test(name, () => expectEveryPath(input, expected));
});

describe("D-150: the card_redacted counts are unchanged", () => {
	const counted = (input: unknown): number =>
		redactDeepCounting(input).redactions;
	test("no card 0, one card 1, two cards 2, card and security code 2, hidden card 1", () => {
		expect(counted("मेरा नाम शर्मा है ❤️")).toBe(0);
		expect(counted("मेरा कार्ड 4111 1111 1111 1111 है")).toBe(1);
		expect(
			counted("पहला 4111 1111 1111 1111 और दूसरा 5555 5555 5555 4444 बस"),
		).toBe(2);
		expect(counted("मेरा कार्ड 4111 1111 1111 1111 है, cvv १२३")).toBe(2);
		expect(counted(`${BEFORE}${everyDigit(CARDS[0], "͏")}${AFTER}`)).toBe(1);
		expect(
			counted({
				a: ["मेरा कार्ड 4111 1111 1111 1111 है"],
				b: { c: `${BEFORE}${everyDigit(CARDS[1], "‍")}${AFTER}` },
			}),
		).toBe(2);
	});
});

// ---------------------------------------------------------------- stored rows

describe("D-150: the stored tool_invocations row keeps the text outside a card byte-identical", () => {
	let h: CallHarness;
	let n = 0;
	beforeAll(async () => {
		h = await CallHarness.open();
	});
	afterAll(async () => {
		await h.deps.close();
	});

	async function store(
		args: unknown,
		result: Record<string, unknown>,
	): Promise<typeof toolInvocations.$inferSelect> {
		n++;
		const claim = await claimInvocation(h.deps, {
			call_id: h.callId,
			tool_call_id: `d150-${n}`,
			tool_name: "request_callback",
			args,
		});
		if (!claim.claimed) throw new Error("not claimed");
		await completeInvocation(h.deps, claim.id, { status: "ok", result });
		const [row] = await h.deps.db
			.select()
			.from(toolInvocations)
			.where(eq(toolInvocations.id, claim.id));
		if (row === undefined) throw new Error("no row");
		return row;
	}

	test("preservation: args and result with no card are stored as given", async () => {
		const texts = PRESERVED.map(([, text]) => text);
		const args = { reason: texts.join(" | "), lines: texts };
		const result = { status: "ok", data: { echoed: texts } };
		const row = await store(args, result);
		expect(row.args).toEqual(args);
		expect(row.result).toEqual(result);
	});

	test("mixed: only each card's range is replaced in args and result", async () => {
		const row = await store(
			{ lines: MIXED.map(([, input]) => input) },
			{ status: "ok", data: { echoed: MIXED.map(([, input]) => input) } },
		);
		expect(row.args).toEqual({ lines: MIXED.map(([, , out]) => out) });
		expect(row.result).toEqual({
			status: "ok",
			data: { echoed: MIXED.map(([, , out]) => out) },
		});
	});

	test("hidden cards: removed whole, the text around them stored as given", async () => {
		const row = await store(
			{ lines: HIDDEN.map(([, input]) => input) },
			{ status: "ok", data: { echoed: HIDDEN.map(([, input]) => input) } },
		);
		expect(row.args).toEqual({ lines: HIDDEN.map(([, , out]) => out) });
		expect(row.result).toEqual({
			status: "ok",
			data: { echoed: HIDDEN.map(([, , out]) => out) },
		});
	});
});

describe("D-150: through the public registry (request_callback), stored args and the audit count", () => {
	let h: CallHarness;
	beforeAll(async () => {
		h = await CallHarness.open();
	});
	afterAll(async () => {
		await h.deps.close();
	});

	async function storedArgs(toolCallId: string): Promise<unknown> {
		const [row] = await h.deps.db
			.select()
			.from(toolInvocations)
			.where(eq(toolInvocations.toolCallId, toolCallId));
		return row?.args;
	}

	async function counts(): Promise<unknown[]> {
		const rows = await h.deps.db
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.action, "card_redacted"),
					eq(auditEvents.callId, h.callId),
				),
			)
			.orderBy(auditEvents.id);
		return rows.map((row) => row.data);
	}

	test("preservation: a reason with no card is stored as given, no card_redacted row", async () => {
		const reason = PRESERVED.map(([, text]) => text).join(" | ");
		const before = await counts();
		await h.tool("request_callback", { reason }, "d150-reg-keep");
		expect(await storedArgs("d150-reg-keep")).toEqual({ reason });
		expect(await counts()).toEqual(before);
	});

	test("mixed Hindi card: stored with only the card replaced, counted once", async () => {
		const before = await counts();
		await h.tool(
			"request_callback",
			{ reason: "मेरा कार्ड 4111 1111 1111 1111 है" },
			"d150-reg-one",
		);
		expect(await storedArgs("d150-reg-one")).toEqual({
			reason: `मेरा कार्ड ${C} है`,
		});
		expect(await counts()).toEqual([...before, { count: 1 }]);
	});

	test("hidden card, a second card and a security code: stored exactly, counted 3", async () => {
		const before = await counts();
		await h.tool(
			"request_callback",
			{
				reason: `${BEFORE}${everyDigit(CARDS[0], "͏")}${AFTER}`,
				preferred_time_text: "पहले 5555 5555 5555 4444 पर, cvv १२३ ❤️ after 2 pm",
			},
			"d150-reg-three",
		);
		expect(await storedArgs("d150-reg-three")).toEqual({
			reason: `${BEFORE}${C}${AFTER}`,
			preferred_time_text: `पहले ${C} पर, cvv ${S} ❤️ after 2 pm`,
		});
		expect(await counts()).toEqual([...before, { count: 3 }]);
	});
});
