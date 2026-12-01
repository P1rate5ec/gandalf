import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { auditEvents, toolInvocations } from "../../../src/db/schema.js";
import {
	decide,
	type PolicyInput,
} from "../../../src/domain/computer_use/policy.js";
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
 * D-137 (Bobby via CTO), frozen REDs: the receptionist's stored tool invocations (invariant 6).
 * Every string a receptionist tool is given or returns is stored through redactDeep
 * (claimInvocation: args; completeInvocation: result) and counted through redactDeepCounting
 * (the public registry, before validation). Before any digit is counted the shared normaliser
 * must strip every default-ignorable code point (assigned or not), every Cf, every Mn/Me, the tag
 * characters and the Hangul fillers, and fold every Unicode decimal digit to ASCII; fail closed.
 *
 * Oracle (independent of src): for every string leaf, fold each \p{Nd} digit to ASCII and drop
 * everything else; no 13-19 digit Luhn-valid run may remain, and the card's digits may not appear.
 * Controls (phone numbers, prices, dates, visit numbers, server hashes, ids) stay byte-identical.
 */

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
	// m-2 security review F-2: unassigned default-ignorables.
	["unassigned default-ignorable U+2065", "\u{2065}"],
	["unassigned default-ignorable U+FFF0", "\u{FFF0}"],
	["unassigned default-ignorable U+FFF8", "\u{FFF8}"],
	["unassigned default-ignorable U+E0080", "\u{E0080}"],
];

/** Non-ASCII decimal digit scripts, by the code point of their zero. */
const SCRIPTS: readonly (readonly [string, number])[] = [
	["fullwidth", 0xff10],
	["Arabic-Indic", 0x0660],
	["Extended Arabic-Indic", 0x06f0],
	["Devanagari", 0x0966],
	["Bengali", 0x09e6],
	["mathematical bold (𝟏)", 0x1d7ce],
	["mathematical monospace", 0x1d7f6],
];

// ---------------------------------------------------------------- oracle

const ND = /\p{Nd}/u;
function foldDigit(char: string): string {
	const code = char.codePointAt(0) ?? 0;
	let start = code;
	while (start > 0 && ND.test(String.fromCodePoint(start - 1))) start--;
	return String((code - start) % 10);
}
/** The string's digits folded to ASCII, everything else (invisibles included) removed. */
const digitsOf = (text: string): string =>
	[...text]
		.filter((char) => ND.test(char))
		.map(foldDigit)
		.join("");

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

function luhnRuns(text: string): string[] {
	const digits = digitsOf(text);
	const found: string[] = [];
	for (let len = 13; len <= 19; len++)
		for (let i = 0; i + len <= digits.length; i++) {
			const run = digits.slice(i, i + len);
			if (luhn(run)) found.push(run);
		}
	return found;
}

/** Every string anywhere in the value (object keys included). */
function leaves(value: unknown, out: string[] = []): string[] {
	if (typeof value === "string") out.push(value);
	else if (Array.isArray(value)) for (const item of value) leaves(item, out);
	else if (value !== null && typeof value === "object")
		for (const [key, item] of Object.entries(value)) {
			out.push(key);
			leaves(item, out);
		}
	return out;
}

/** What a reader of the stored value could recover: card-like runs, per string leaf. */
function exposed(value: unknown, card: string): string[] {
	const found: string[] = [];
	for (const leaf of leaves(value)) {
		const runs = luhnRuns(leaf);
		if (runs.length > 0 || digitsOf(leaf).includes(card))
			found.push(JSON.stringify(leaf));
	}
	return found;
}

// ---------------------------------------------------------------- inputs

const everyDigit = (card: string, sep: string): string => [...card].join(sep);
const midCard = (card: string, sep: string): string =>
	`${card.slice(0, 8)}${sep}${card.slice(8)}`;
const grouped = (card: string, sep: string): string =>
	(card.match(/.{1,4}/g) ?? []).map((g) => [...g].join(sep)).join(" ");
const inScript = (card: string, zero: number): string =>
	[...card].map((d) => String.fromCodePoint(zero + Number(d))).join("");

const PLACEMENTS: readonly (readonly [
	string,
	(card: string, sep: string) => string,
])[] = [
	["between every digit", everyDigit],
	["once mid-card", midCard],
	["inside spaced groups of four", grouped],
];

/** The shapes a tool's arguments and results take: strings, nested objects, arrays. */
const SHAPES: readonly (readonly [string, (text: string) => unknown])[] = [
	["a bare string", (text) => `my card number is ${text}`],
	[
		"a nested object",
		(text) => ({ caller: { notes: { said: `card ${text} thanks` } } }),
	],
	["an array", (text) => ["first", `card ${text}`, "last"]],
	[
		"an array of objects in an object",
		(text) => ({
			items: [{ kind: "note", lines: [`pay with ${text}`] }],
			status: "ok",
		}),
	],
];

// ---------------------------------------------------------------- controls

const HASH = createHash("sha256").update("visit 48213907").digest("hex");
const CONTROLS: readonly string[] = [
	"+1 416 555 0101",
	"+14165550101",
	"(416) 555-0101",
	"416-555-0101",
	"call me on 416 555 0101",
	"$1,234.56",
	"CAD 12,500.00",
	"the quote is $18,750 plus 13% HST",
	"1250000",
	"2026-11-30",
	"30/11/2026",
	"2026-11-30T14:05:00.000Z",
	"Tuesday the 30th at 2:30 pm",
	"48213907",
	"visit 4821 3907",
	"visit number 4821-3907",
	HASH,
	`sha256:${HASH}`,
	"0b8f6a4e-3c1d-4e2a-9f7b-1a2b3c4d5e6f",
	"12 Main St, Unit 4, Toronto ON M5V 2T6",
];
const CONTROL_OBJECT = {
	phone: CONTROLS[0],
	quote: { total: CONTROLS[5], lines: [CONTROLS[7], CONTROLS[8]] },
	when: [CONTROLS[9], CONTROLS[11]],
	visit_number: CONTROLS[13],
	payload_sha256: HASH,
	confirmation_id: CONTROLS[18],
	amount_minor: 123456,
	ok: true,
	none: null,
};

// ---------------------------------------------------------------- redactDeep

describe("D-137: redactDeep strips every separator class before counting digits", () => {
	for (const [name, sep] of SEPARATORS)
		for (const [placement, place] of PLACEMENTS)
			test(`${name} ${placement}`, () => {
				for (const card of CARDS)
					for (const [shape, make] of SHAPES) {
						const out = redactDeep(make(place(card, sep)));
						expect(exposed(out, card), `${shape}, ${card}`).toEqual([]);
					}
			});
});

describe("D-137: redactDeep folds every decimal digit script before counting", () => {
	for (const [name, zero] of SCRIPTS)
		test(`${name} digits`, () => {
			for (const card of CARDS)
				for (const [shape, make] of SHAPES) {
					const out = redactDeep(make(inScript(card, zero)));
					expect(exposed(out, card), `${shape}, ${card}`).toEqual([]);
				}
		});
	for (const [name, zero] of SCRIPTS)
		test(`${name} digits with U+034F between them`, () => {
			for (const card of CARDS) {
				const out = redactDeep({
					note: [`card ${[...inScript(card, zero)].join("͏")}`],
				});
				expect(exposed(out, card), card).toEqual([]);
			}
		});
});

describe("D-137: redactDeepCounting (the public registry, before validation) strips and counts", () => {
	for (const [name, sep] of SEPARATORS)
		test(`${name} between every digit`, () => {
			for (const card of CARDS) {
				const out = redactDeepCounting({
					reason: `card ${everyDigit(card, sep)}`,
				});
				expect(exposed(out.value, card), card).toEqual([]);
				expect(out.redactions, card).toBeGreaterThanOrEqual(1);
			}
		});
	for (const [name, zero] of SCRIPTS)
		test(`${name} digits`, () => {
			for (const card of CARDS) {
				const out = redactDeepCounting({
					reason: `card ${inScript(card, zero)}`,
				});
				expect(exposed(out.value, card), card).toEqual([]);
				expect(out.redactions, card).toBeGreaterThanOrEqual(1);
			}
		});
});

describe("D-137 controls: redactDeep leaves ordinary figures exactly as they were", () => {
	for (const text of CONTROLS)
		test(`unchanged: ${JSON.stringify(text)}`, () => {
			expect(redactDeep(text)).toBe(text);
			expect(redactDeep({ a: [{ b: text }] })).toEqual({ a: [{ b: text }] });
			expect(redactDeepCounting(text)).toEqual({ value: text, redactions: 0 });
		});
	test("a tool result made of phone, price, dates, visit number, hash and ids is unchanged", () => {
		expect(redactDeep(CONTROL_OBJECT)).toEqual(CONTROL_OBJECT);
	});
});

// ---------------------------------------------------------------- stored rows

describe("D-137: the stored tool_invocations row (args and result) holds no card", () => {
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
			tool_call_id: `d137-${n}`,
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

	for (const [name, sep] of SEPARATORS)
		test(`${name}: args and result stored without the card`, async () => {
			for (const card of CARDS) {
				const row = await store(
					{
						reason: `card ${everyDigit(card, sep)}`,
						extra: [midCard(card, sep)],
					},
					{
						status: "ok",
						data: { echoed: { lines: [`card ${grouped(card, sep)}`] } },
					},
				);
				expect(exposed(row.args, card), `args, ${card}`).toEqual([]);
				expect(exposed(row.result, card), `result, ${card}`).toEqual([]);
			}
		});

	for (const [name, zero] of SCRIPTS)
		test(`${name} digits: args and result stored without the card`, async () => {
			for (const card of CARDS) {
				const row = await store(
					{ reason: `card ${inScript(card, zero)}` },
					{ status: "ok", data: { echoed: [inScript(card, zero)] } },
				);
				expect(exposed(row.args, card), `args, ${card}`).toEqual([]);
				expect(exposed(row.result, card), `result, ${card}`).toEqual([]);
			}
		});

	test("controls: phone numbers, prices, dates, visit numbers and hashes are stored as given", async () => {
		const row = await store(
			{ reason: CONTROLS.join(" | "), details: CONTROL_OBJECT },
			{ status: "ok", data: CONTROL_OBJECT },
		);
		expect(row.args).toEqual({
			reason: CONTROLS.join(" | "),
			details: CONTROL_OBJECT,
		});
		expect(row.result).toEqual({ status: "ok", data: CONTROL_OBJECT });
	});
});

describe("D-137: through the public registry (request_callback), the stored args hold no card", () => {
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

	for (const [index, [name, sep]] of SEPARATORS.entries())
		test(`${name} between every digit`, async () => {
			const card = CARDS[index % CARDS.length] ?? CARDS[0];
			const id = `reg-sep-${index}`;
			await h.tool(
				"request_callback",
				{ reason: `call me back, card ${everyDigit(card, sep)}` },
				id,
			);
			const args = await storedArgs(id);
			expect(args).toBeDefined();
			expect(exposed(args, card)).toEqual([]);
		});

	test("a card the registry removed is counted in the card_redacted audit row", async () => {
		const before = await h.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "card_redacted"));
		await h.tool(
			"request_callback",
			{ reason: `card ${everyDigit(CARDS[0], "͏")}` },
			"reg-count",
		);
		const after = await h.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "card_redacted"));
		expect(after.length).toBe(before.length + 1);
	});

	test("control: ordinary figures in a tool's args are stored as given", async () => {
		const reason =
			"call 416 555 0101 about visit 48213907, quote $18,750 on 2026-11-30";
		await h.tool("request_callback", { reason }, "reg-control");
		expect(await storedArgs("reg-control")).toEqual({ reason });
	});
});

// ---------------------------------------------------------------- other card-redaction users

/*
 * The other users of card redaction that caller or visitor input reaches, outside the owner
 * registry and the speech path: resale's cleanText, the website's withoutCards, the spool's
 * redactedCapture; and CARD_DIGITS in the computer-use policy (caller text can reach what the
 * owner agent types). One pinned case each, with a control.
 */

describe("D-137: other card-redaction users reachable from caller input", () => {
	const card = CARDS[0];
	const hidden = everyDigit(card, "͏");
	const filler = everyDigit(card, "ㅤ");

	test("resale cleanText (stored free text) strips separators before counting", () => {
		for (const text of [hidden, filler, everyDigit(card, "\u{FFF0}")]) {
			const out = cleanText(`buyer says card ${text}`, 2000);
			expect(exposed(out ?? "", card)).toEqual([]);
		}
		expect(cleanText("pick up 2026-11-30, $1,234.56, 416 555 0101", 2000)).toBe(
			"pick up 2026-11-30, $1,234.56, 416 555 0101",
		);
	});

	test("website withoutCards (what a visitor typed) strips separators before counting", () => {
		for (const text of [hidden, filler, everyDigit(card, "́")]) {
			expect(exposed(withoutCards(`card ${text}`), card)).toEqual([]);
		}
		expect(withoutCards("visit 48213907, call +1 416 555 0101")).toBe(
			"visit 48213907, call +1 416 555 0101",
		);
	});

	test("spool redactedCapture (captured fields) strips separators before counting", () => {
		const record = {
			spool_id: "0b8f6a4e-3c1d-4e2a-9f7b-1a2b3c4d5e6f",
			recorded_at: "2026-11-30T14:05:00.000Z",
			call: {
				provider: "sim",
				provider_call_id: "call-1",
				from_e164: "+14165550101",
				to_e164: null,
			},
			captured: {
				name: "Ana Lima",
				phone: "+1 416 555 0101",
				address: `12 Main St ${filler}`,
				need_summary: `pay with ${hidden}`,
			},
			turns: [],
			reason: "db_down",
		} as SpoolRecord;
		const out = redactedCapture(record);
		expect(exposed(out, card)).toEqual([]);
		expect(out.phone).toBe("+1 416 555 0101");
		expect(out.name).toBe("Ana Lima");
	});

	const policy = (text: string): PolicyInput => ({
		nowMs: 1_000,
		killed: false,
		expiresAtMs: 10_000,
		allow: ["type"],
		actionsThisMinute: 0,
		actionsThisSession: 0,
		perMinute: 30,
		perSession: 200,
		approvedKeys: [],
		usedKeys: [],
		action: { name: "type", text },
	});

	test("computer-use policy CARD_DIGITS refuses typing a card split by separators or in other digits", () => {
		for (const text of [
			hidden,
			filler,
			everyDigit(card, "\u{E0031}"),
			inScript(card, 0xff10),
			inScript(card, 0x0660),
			inScript(card, 0x1d7ce),
		])
			expect(decide(policy(text)), JSON.stringify(text)).toEqual({
				effect: "deny",
				reason: "card_digits",
			});
		expect(decide(policy("+1 416 555 0101")).effect).not.toBe("deny");
	});
});
