import { expect } from "vitest";
import {
	CardScreen,
	detectCrossTurnCard,
	passesLuhn,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";
import type { CarrierSettings } from "../../../src/http/carrier/settings.js";
import { inboundText } from "../../../src/http/carrier/texts.js";
import { guardCallerCardTexts } from "../../../src/receptionist/provider_card_guard.js";

/*
 * RD-2 revision 8, rows RD-01 to RD-114, RD-117 to RD-120, RD-122 to RD-129 and RD-28r (RD-115
 * and RD-116 are in edge_review.test.ts; rule K and RD-121 in rule_k.test.ts). [M] in an expected string is the
 * card mark. "unchanged" means that turn's own text. Call-note rows are not here.
 * A rate uses the section 5 generator: seed 11, x ← (1103515245·x + 12345) mod 2^31.
 */

export type Path = "T1" | "T2" | "TR" | "G" | "IN";

const MARK = "[card number removed]";
const EN = "\u2013";
const EM = "\u2014";
const NBSP = "\u00a0";
const THIN = "\u2009";
const MID = "\u00b7";
const ZW = "\u200b";
const AR = "\u0662\u0662";
const FW = "\uff0f";
const CARD = "4111 1111 1111 1111";
const VISA = `my card is ${CARD}`;
const AMEX = "3782 822463 10005";

type Kind = "speech" | "keypad";
type Out = string;

interface Turn {
	readonly text: string;
	readonly kind?: Kind;
}

interface Sample {
	readonly paths?: readonly Path[];
	readonly turns: readonly Turn[];
	readonly out: readonly Out[];
	/** Exactly one mark and no digit, or a mark and no digit. */
	readonly loose?: "one-mark" | "has-mark";
	/** CardScreen must report these burned digits (RD-98). */
	readonly digits?: string;
	readonly ms?: number;
	/**
	 * The row names no output (RD-93 is a time bound against main, which this
	 * worktree already is). The path must return one string per turn.
	 */
	readonly returns?: true;
}

export interface Row {
	readonly id: string;
	readonly summary: string;
	readonly paths: readonly Path[];
	readonly samples: readonly Sample[];
	readonly rate?: "pairs" | "zip" | "glued" | "boxes" | "aside" | "plus";
	readonly slow?: boolean;
}

const speech = (text: string): Turn => ({ text });
const keys = (text: string): Turn => ({ text, kind: "keypad" });

function sample(
	turns: readonly Turn[],
	out: readonly Out[],
	extra: Omit<Sample, "turns" | "out"> = {},
): Sample {
	return { turns, out, ...extra };
}

function one(
	text: string,
	out: Out,
	extra: Omit<Sample, "turns" | "out"> = {},
): Sample {
	return sample([speech(text)], [out], extra);
}

function two(
	a: string,
	b: string,
	oa: Out,
	ob: Out,
	extra: Omit<Sample, "turns" | "out"> = {},
	second: Turn = speech(b),
): Sample {
	return sample([speech(a), second], [oa, ob], extra);
}

const SETTINGS: CarrierSettings = {
	public_url: "https://phone.example.com",
	account_id: "AC",
	phone_number: "+14165550100",
	voice: false,
	texts: true,
	voicemail: false,
	language: "en",
	max_calls: 1,
	silence_ms: 1_000,
};

const fill = (out: string, input: string): string =>
	(out === "unchanged" ? input : out).replaceAll("[M]", MARK);

function screenOf(turns: readonly Turn[]): {
	texts: string[];
	digits: string[];
} {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	const digits: string[] = [];
	turns.forEach((turn, seq) => {
		const out = screen.push(seq, turn.text, turn.kind ?? "speech");
		kept.set(seq, out.text);
		for (const item of out.burned) kept.set(item.seq, item.text);
		digits.push(...out.burned_digits);
	});
	return { texts: [...kept.values()], digits };
}

function guardOf(turns: readonly Turn[]): string[] {
	const messages = turns.map((turn) => ({
		role: "user" as const,
		text:
			turn.kind === "keypad"
				? `[keypad: caller pressed ${turn.text}]`
				: turn.text,
	}));
	return guardCallerCardTexts(messages).map((message, index) => {
		const text = "text" in message ? message.text : "";
		if (turns[index]?.kind !== "keypad") return text;
		const prefix = "[keypad: caller pressed ";
		// The event is `[keypad: caller pressed <keys>]`. The closing bracket
		// is the event's, not a key.
		if (text.startsWith(prefix) && text.endsWith("]"))
			return text.slice(prefix.length, -1);
		return text;
	});
}

function inboundOf(turns: readonly Turn[]): string[] {
	return turns.map((turn, index) => {
		const got = inboundText(SETTINGS, {
			id: `rd2msg${index}`,
			from: "+14165550199",
			to: "+14165550100",
			body: turn.text,
		});
		if (got === undefined) throw new Error("inboundText rejected the message");
		return got.body;
	});
}

function textsOf(
	path: Path,
	sample: Sample,
): { texts: string[]; digits: string[] } {
	if (path === "T1") {
		const turn = sample.turns[0];
		if (turn === undefined || sample.turns.length !== 1)
			throw new Error("T1 takes one text");
		return { texts: [redactCardNumbers(turn.text).text], digits: [] };
	}
	if (path === "T2") {
		const [first, second] = sample.turns;
		if (
			first === undefined ||
			second === undefined ||
			sample.turns.length !== 2
		)
			throw new Error("T2 takes two turns");
		// The build's detectCrossTurnCard screens both raw turns itself (Build 1
		// ruling 1); pre-redacted turns hide RD-05's B2 window.
		const across = detectCrossTurnCard(first.text, second.text);
		return { texts: [across.previous, across.current], digits: [] };
	}
	if (path === "IN") return { texts: inboundOf(sample.turns), digits: [] };
	if (path === "TR") return screenOf(sample.turns);
	return { texts: guardOf(sample.turns), digits: [] };
}

function expectSample(path: Path, row: Row, item: Sample): void {
	const started = performance.now();
	const got = textsOf(path, item);
	if (item.ms !== undefined)
		expect(performance.now() - started, row.id).toBeLessThan(item.ms);
	if (item.loose === "one-mark" || item.loose === "has-mark") {
		const text = got.texts.join("\n");
		const marks = text.match(/\[card number removed\]/g) ?? [];
		if (item.loose === "one-mark") expect(marks, text).toHaveLength(1);
		else expect(text, text).toContain(MARK);
		expect(text, text).not.toMatch(/\d/);
		return;
	}
	if (item.returns === true) {
		expect(got.texts, row.id).toHaveLength(item.turns.length);
		return;
	}
	const expected = item.turns.map((turn, index) =>
		fill(item.out[index] ?? "unchanged", turn.text),
	);
	expect(got.texts, item.turns.map((turn) => turn.text).join(" | ")).toEqual(
		expected,
	);
	if (item.digits !== undefined && path === "TR")
		expect(got.digits.join(""), got.digits.join(",")).toContain(item.digits);
}

function rndOf(seed: number): (n: number) => number {
	let state = BigInt(seed);
	return (n) => {
		state = (1103515245n * state + 12345n) % 2147483648n;
		return Number(state % BigInt(n));
	};
}

const pad = (n: number, width: number): string =>
	String(n).padStart(width, "0");

function phone555(rnd: (n: number) => number): string {
	return `${200 + rnd(700)} 555 01${pad(rnd(100), 2)}`;
}

const digits = (text: string): string => text.replace(/\D/g, "");

function within(label: string, percent: number, target: number): void {
	expect(percent, `${label} ${percent.toFixed(1)}`).toBeGreaterThanOrEqual(
		target - 2,
	);
	expect(percent, `${label} ${percent.toFixed(1)}`).toBeLessThanOrEqual(
		target + 2,
	);
}

function outputOf(path: Path, turns: readonly Turn[]): string {
	return textsOf(path, sample(turns, [])).texts.join("\n");
}

function pairs(path: Path): void {
	const styles = ["comma", "or", "turns"] as const;
	for (const style of styles) {
		if (path === "T1" && style === "turns") continue;
		const rnd = rndOf(11);
		let lost = 0;
		for (let i = 0; i < 4_000; i++) {
			const a = phone555(rnd);
			const b = phone555(rnd);
			const text =
				style === "turns"
					? outputOf(path, [speech(`my number is ${a}`), speech(b)])
					: outputOf(path, [
							speech(
								style === "comma"
									? `my number is ${a}, ${b}`
									: `my number is ${a} or ${b}`,
							),
						]);
			const body = digits(text);
			if (!body.includes(digits(a)) || !body.includes(digits(b))) lost++;
		}
		within(`555 ${style}`, (lost / 4_000) * 100, 86.6);
	}
}

function zip(path: Path): void {
	const rnd = rndOf(11);
	let masked = 0;
	for (let i = 0; i < 4_000; i++) {
		const phone = phone555(rnd);
		const text = outputOf(path, [
			speech(`my number is ${phone} ${pad(rnd(100_000), 5)}`),
		]);
		if (!digits(text).includes(digits(phone))) masked++;
	}
	within("zip", (masked / 4_000) * 100, 30.2);
}

function gluedNumber(rnd: (n: number) => number, a: number, b: number): string {
	let text = String(1 + rnd(9));
	for (const width of [a, b])
		for (let i = 0; i < width; i++) text += String(rnd(10));
	return text;
}

function glued(path: Path): void {
	for (const [label, a, b, target] of [
		["14", 6, 7, 27.9],
		["17", 8, 8, 81.7],
		["19", 9, 9, 95.1],
	] as const) {
		const rnd = rndOf(11);
		let masked = 0;
		for (let i = 0; i < 4_000; i++) {
			const text = outputOf(path, [speech(gluedNumber(rnd, a, b))]);
			if (text.includes(MARK)) masked++;
		}
		within(label, (masked / 4_000) * 100, target);
	}
}

function visa16(rnd: (n: number) => number): string {
	for (;;) {
		let text = "4";
		for (let i = 0; i < 15; i++) text += String(rnd(10));
		if (passesLuhn(text)) return text;
	}
}

function boxes(path: Path): void {
	const rnd = rndOf(11);
	let masked = 0;
	for (let i = 0; i < 4_000; i++) {
		const card = visa16(rnd)
			.replace(/(.{4})/g, "$1 ")
			.trim();
		const nnnn = pad(rnd(10_000), 4);
		const text = outputOf(path, [
			speech(`my card is ${card} for ${nnnn} boxes`),
		]);
		const after = text.split("for ").at(-1) ?? "";
		if (!after.includes(nnnn)) masked++;
	}
	within("boxes", (masked / 4_000) * 100, 93.7);
}

function aside(path: Path): void {
	const rnd = rndOf(11);
	let left = 0;
	for (let i = 0; i < 2_000; i++) {
		const groups = visa16(rnd).match(/.{4}/g);
		if (groups === null) throw new Error("visa");
		const n = rnd(10);
		const mid = rnd(2) === 0 ? `um ${n}` : String(n);
		const text = outputOf(path, [
			speech(`my card is ${groups[0]} ${groups[1]}`),
			speech(mid),
			speech(`${groups[2]} ${groups[3]}`),
		]);
		if (groups.some((group) => text.includes(group))) left++;
	}
	expect(left, `groups left ${left}`).toBe(0);
}

/**
 * RD-117 / FL-179: `call me at +D…` said alone, `+`, a first digit 1 to 9,
 * then random digits, 12 to 15 digits in all (seed 11 for each length, N 4,000).
 */
function plus(path: Path): void {
	const targets: ReadonlyArray<readonly [number, number]> = [
		[12, 0.0],
		[13, 10.0],
		[14, 20.8],
		[15, 29.4],
	];
	for (const [length, target] of targets) {
		const rnd = rndOf(11);
		let masked = 0;
		for (let i = 0; i < 4_000; i++) {
			let number = String(1 + rnd(9));
			while (number.length < length) number += String(rnd(10));
			const text = outputOf(path, [speech(`call me at +${number}`)]);
			if (!text.includes(number)) masked++;
		}
		within(`plus ${length}`, (masked / 4_000) * 100, target);
	}
}

const RATES = {
	pairs,
	zip,
	glued,
	boxes,
	aside,
	plus,
} as const;

export function rowsFor(path: Path): readonly Row[] {
	return ROWS.filter(
		(row) =>
			row.paths.includes(path) ||
			row.samples.some((item) => item.paths?.includes(path)),
	);
}

export function checkRow(row: Row, path: Path): void {
	if (row.rate !== undefined) {
		RATES[row.rate](path);
		// A rate row may also pin fixed samples (RD-117).
		if (row.samples.length === 0) return;
	}
	const items = row.samples.filter((item) =>
		(item.paths ?? row.paths).includes(path),
	);
	expect(items.length, row.id).toBeGreaterThan(0);
	for (const item of items) expectSample(path, row, item);
}

const kept = "unchanged";
const mark = "[M]";

export const ROWS: readonly Row[] = [
	{
		id: "01",
		summary: "a phone said alone is kept",
		paths: ["T1", "TR", "G"],
		samples: [one("my number is 416 555 0101", kept)],
	},
	{
		id: "02",
		summary: "a spaced Visa is one mark",
		paths: ["T1", "TR", "G", "IN"],
		samples: [one(VISA, "my card is [M]")],
	},
	{
		id: "03",
		summary: "a spaced Amex is one mark",
		paths: ["T1", "TR", "G"],
		samples: [one(`the card is ${AMEX}`, "the card is [M]")],
	},
	{
		id: "04",
		summary: "a phone then a card in one text is one mark",
		paths: ["T1", "TR", "G"],
		samples: [one(`my number is 416 555 0101 ${CARD}`, "my number is [M]")],
	},
	{
		id: "05",
		summary: "a phone then a card on the next turn",
		paths: ["T2", "TR", "G"],
		samples: [two("my number is 416 555 0101", CARD, "my number is [M]", mark)],
	},
	{
		id: "06",
		summary: "a card then a phone after a dot keeps the phone",
		paths: ["T1", "TR", "G"],
		samples: [one(`${VISA}. 416 555 0123`, "my card is [M]. 416 555 0123")],
	},
	{
		id: "07",
		summary: "a phone on the next turn is kept",
		paths: ["T2", "TR", "G"],
		samples: [two(VISA, "416 555 0101", "my card is [M]", kept)],
	},
	{
		id: "08",
		summary: "um before a later phone does not take the phone",
		paths: ["T2", "TR", "G"],
		samples: [two(CARD, "um 416 555 0101", mark, kept)],
	},
	{
		id: "09",
		summary: "a later toll-free number is kept",
		paths: ["T2", "TR", "G"],
		samples: [two(VISA, "1-800-555-0101", "my card is [M]", kept)],
	},
	{
		id: "10",
		summary: "it's before a later phone keeps the phone",
		paths: ["TR", "G"],
		samples: [
			two(VISA, "it's 416 555 0101 for a call back", "my card is [M]", kept),
		],
	},
	{
		id: "11",
		summary: "a card then a phone after a comma keeps the phone",
		paths: ["T1", "TR", "G"],
		samples: [one(`${CARD}, 416 555 0101`, "[M], 416 555 0101")],
	},
	{
		id: "12",
		summary: "the 17th digit on the next turn is masked",
		paths: ["T2", "TR", "G"],
		samples: [
			two(VISA, "4 boxes please", "my card is [M]", "[M] boxes please"),
		],
	},
	{
		id: "13",
		summary: "a house number on the next turn loses its digits",
		paths: ["T2", "TR", "G"],
		samples: [
			two(CARD, "12 main street please", mark, "[M] main street please"),
		],
	},
	{
		id: "14",
		summary: "a second phone after a masked run is kept",
		paths: ["T2", "TR", "G"],
		samples: [
			two(
				"my number is 558 555 0194 50740",
				"416 555 0101",
				"my number is [M]",
				kept,
			),
		],
	},
	{
		id: "15",
		summary: "a phone and the digits after it complete a window",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					speech(VISA),
					speech("416 555 0101"),
					speech("12 Elm Street"),
					speech("2"),
				],
				["my card is [M]", mark, "[M] Elm Street", mark],
			),
		],
	},
	{
		id: "16",
		summary: "a phone and a ZIP that pass Luhn are one mark",
		paths: ["T1", "IN", "TR", "G"],
		samples: [one("my number is 416 555 0103, 90210", "my number is [M]")],
	},
	{
		id: "17",
		summary: "a phone and a ZIP that fail Luhn are kept",
		paths: ["T1", "TR", "G"],
		samples: [one("my number is 416 555 0103, 90211", kept)],
	},
	{
		id: "18",
		summary: "a phone and a house number are masked, the street stays",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is 416 555 0101, 742 Evergreen Terrace",
				"my number is [M] Evergreen Terrace",
			),
		],
	},
	{
		id: "19",
		summary: "a phone and a budget are masked up to the words",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is 416 555 0107 and 2500 is my budget",
				"my number is [M] is my budget",
			),
		],
	},
	{
		id: "20",
		summary: "an extension that completes a window is one mark",
		paths: ["T1", "TR", "G"],
		samples: [one("call me at 416 555 0123 extension 1007", "call me at [M]")],
	},
	{
		id: "21",
		summary: "a short extension leaves the phone",
		paths: ["T1", "TR", "G"],
		samples: [one("call me at 416 555 0123 ext 07", kept)],
	},
	{
		id: "22",
		summary: "a +1 phone and a house number, the lead goes",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is +1 416 555 0101, 1200 Main Street",
				"my number is [M] Main Street",
			),
		],
	},
	{
		id: "23",
		summary: "a glued +1 phone and a house number, the lead goes",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is +14165550101, 1200 Main Street",
				"my number is [M] Main Street",
			),
		],
	},
	{
		id: "24",
		summary: "a ZIP on the next turn masks the phone",
		paths: ["T2", "TR", "G"],
		samples: [
			two("my number is 416 555 0103", "90210", "my number is [M]", mark),
		],
	},
	{
		id: "25",
		summary: "a house number on the next turn masks the phone",
		paths: ["T2", "TR", "G"],
		samples: [
			two(
				"my number is 416 555 0101",
				"742 Evergreen Terrace",
				"my number is [M]",
				"[M] Evergreen Terrace",
			),
		],
	},
	{
		id: "26",
		summary: "keyed digits after a phone mask both",
		paths: ["TR", "G"],
		samples: [
			two(
				"call me at 416 555 0104",
				"456#",
				"call me at [M]",
				"[M]#",
				{},
				keys("456#"),
			),
		],
	},
	{
		id: "27",
		summary: "two phones in one text that pass Luhn are one mark",
		paths: ["T1", "TR", "G"],
		samples: [
			one("my number is 416 555 0101, 416 555 0199", "my number is [M]"),
		],
	},
	{
		id: "28",
		summary: "two phones joined by or are two marks",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is 416 555 0101 or 416 555 0199",
				"my number is [M] or [M]",
			),
		],
	},
	{
		id: "28r",
		summary: "a phone is lost in 86.6% of 555 pairs",
		paths: ["T1", "TR", "G"],
		samples: [],
		rate: "pairs",
		slow: true,
	},
	{
		id: "29",
		summary: "a phone plus five digits is masked in 30.2%",
		paths: ["T1", "IN", "TR", "G"],
		samples: [],
		rate: "zip",
		slow: true,
	},
	{
		id: "30",
		summary: "a card said in a phone's groups is one mark",
		paths: ["T1", "TR", "G", "IN"],
		samples: [
			one("my number is 424 242 4242 424242", "my number is [M]"),
			one("my number is 424-242-4242-424242", "my number is [M]"),
			one("my number is 424.242.4242.424242", "my number is [M]"),
			one("my number is 4242424242 424242", "my number is [M]"),
			one("the number is 555 555 5555 554444", "the number is [M]"),
			one("call me at 378 282 2463 10005", "call me at [M]"),
			one("my number is 401 288 8888 881881", "my number is [M]"),
			one("my number is 510 510 5105 105100", "my number is [M]"),
			one("my number is 305 693 0009 020004", "my number is [M]"),
			one("my number is 356 600 2020 360505", "my number is [M]"),
			one("my number is 422 222 2222 222", "my number is [M]"),
		],
	},
	{
		id: "31",
		summary: "an expiry after a card is kept",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is 424 242 4242 424242 exp 12/27",
				"my number is [M] exp 12/27",
			),
		],
	},
	{
		id: "32",
		summary: "digit words and full-width digits are one mark",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is 424 242 4242 four two four two four two",
				"my number is [M]",
			),
			one(
				"my number is ４２４ ２４２ ４２４２ ４２４２４２",
				"my number is [M]",
			),
		],
	},
	{
		id: "33",
		summary: "a lead in front of a card goes into the mark",
		paths: ["T1", "TR", "G"],
		samples: [
			one("call me at +1 424 242 4242 424242", "call me at [M]"),
			one("call me at 1 424 242 4242 424242", "call me at [M]"),
			one("+44 424 242 4242 4242", mark),
		],
	},
	{
		id: "34",
		summary: "a glued 1 and a card, including the next turn",
		paths: ["T1", "T2", "TR", "G"],
		samples: [
			one("my number is 14242424242 424242", "my number is [M]", {
				paths: ["T1", "TR", "G"],
			}),
			two("my number is +14242424242", "424242", "my number is [M]", mark, {
				paths: ["T2", "TR", "G"],
			}),
		],
	},
	{
		id: "35",
		summary: "digits glued after a card go too",
		paths: ["T1", "TR", "G"],
		samples: [one("my number is 424 242 4242 42424299", "my number is [M]")],
	},
	{
		id: "36",
		summary: "a card finished on the next turn, lead included",
		paths: ["T2", "TR", "G"],
		samples: [
			two("my number is 424 242 4242", "42424299", "my number is [M]", mark),
			two("my number is 1 424 242 4242", "42424299", "my number is [M]", mark),
			two("my number is +1 424 242 4242", "42424299", "my number is [M]", mark),
		],
	},
	{
		id: "37",
		summary: "a card split over three turns",
		paths: ["TR", "G"],
		samples: [
			sample(
				[speech("my number is 424 242 4242"), speech("424"), speech("242")],
				["my number is [M]", mark, mark],
			),
			sample(
				[speech("my number is 424 242 4242"), speech("4242"), speech("42")],
				["my number is [M]", mark, mark],
				{ paths: ["G"] },
			),
		],
	},
	{
		id: "38",
		summary: "a phone with seven more digits is one mark",
		paths: ["T1", "TR", "G"],
		samples: [one("call me at 650 555 0123 4242422", "call me at [M]")],
	},
	{
		id: "39",
		summary: "seven digits on the next turn mask the phone",
		paths: ["T2", "TR", "G"],
		samples: [
			two("call me at 650 555 0123", "4242422", "call me at [M]", mark),
		],
	},
	{
		id: "40",
		summary: "a card said as three turns after a phone shape",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					speech("my number is 555 424 2424"),
					speech("242"),
					speech("424242 that's my card"),
				],
				["my number is [M]", mark, "[M] that's my card"],
			),
		],
	},
	{
		id: "41",
		summary: "the rest of a card on the next turn, with card words",
		paths: ["TR", "G"],
		samples: [
			two(
				"my number is 555 424 2424",
				"242424242 is my card number",
				"my number is [M]",
				"[M] is my card number",
			),
		],
	},
	{
		id: "42",
		summary: "a card that starts in a phone's last group",
		paths: ["T1", "TR", "G", "IN"],
		samples: [one("call me at 416 555 4242 4242 4242 4242", "call me at [M]")],
	},
	{
		id: "43",
		summary: "the same card finished on the next turn",
		paths: ["T2", "TR", "G"],
		samples: [
			two("call me at 416 555 4242", "4242 4242 4242", "call me at [M]", mark),
		],
	},
	{
		id: "44",
		summary: "a Visa said in a phone's groups",
		paths: ["T1", "TR", "G"],
		samples: [one("call me at 905 555 4111 1111 1111 1111", "call me at [M]")],
	},
	{
		id: "45",
		summary: "a phone whose following card does not start at its first digit",
		paths: ["T1", "TR", "G"],
		samples: [
			one(`call me at 416 555 0108 ${CARD}`, `call me at 416 555 0108 [M]`),
		],
	},
	{
		id: "46",
		summary: "that phone stays when more digits follow the card",
		paths: ["T1", "TR", "G"],
		samples: [
			one(`call me at 416 555 0108 ${CARD} 22`, "call me at 416 555 0108 [M]"),
		],
	},
	{
		id: "47",
		summary: "the same phone and card in two turns",
		paths: ["T2", "TR", "G"],
		samples: [two("call me at 416 555 0108", CARD, kept, mark)],
	},
	{
		id: "48",
		summary: "another phone kept in front of a card",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"call me at 416 555 0104 4111 1111 1111 1111",
				"call me at 416 555 0104 [M]",
			),
		],
	},
	{
		id: "49",
		summary: "a card-shaped window from the phone's first digit",
		paths: ["T1", "TR", "G"],
		samples: [
			one("call me at 416 555 0106 4242 4242 4242 4242", "call me at [M]"),
		],
	},
	{
		id: "50",
		summary: "a tail after a kept phone, in one text and two turns",
		paths: ["T1", "T2", "TR", "G"],
		samples: [
			one(
				"my number is 416 555 0123 4242 4242 4242 424299",
				"my number is 416 555 0123 [M]",
				{ paths: ["T1", "TR", "G"] },
			),
			two(
				"my number is 416 555 0123 4242 4242 4242",
				"424299",
				"my number is 416 555 0123 [M]",
				mark,
				{ paths: ["T2", "TR", "G"] },
			),
		],
	},
	{
		id: "51",
		summary: "a card keyed in two parts after a phone",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					speech("my number is 416 555 0106"),
					keys("42424242#"),
					keys("42424242#"),
				],
				["my number is [M]", "[M]#", "[M]#"],
			),
		],
	},
	{
		id: "52",
		summary: "a card spoken in two parts after a phone",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					speech("my number is 416 555 0106"),
					speech("4242 4242"),
					speech("4242 4242"),
				],
				["my number is [M]", mark, mark],
			),
		],
	},
	{
		id: "53",
		summary: "a unit number joined by words to a phone",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my unit is 4106, call me at 416 555 0101",
				"my unit is [M], call me at [M]",
			),
		],
	},
	{
		id: "54",
		summary: "more digits after that unit, spoken or keyed",
		paths: ["TR", "G"],
		samples: [
			two(
				"my unit is 1007, call me at 416 555 0101",
				"316",
				"my unit is [M], call me at [M]",
				mark,
			),
			two(
				"my unit is 1007, call me at 416 555 0101",
				"316",
				"my unit is [M], call me at [M]",
				mark,
				{},
				keys("316"),
			),
		],
	},
	{
		id: "55",
		summary: "a phone and three more digits with card words",
		paths: ["T1", "TR", "G"],
		samples: [
			one("my card number is 416 555 0101 742", "my card number is [M]"),
		],
	},
	{
		id: "56",
		summary: "a Visa split over two turns",
		paths: ["T2", "TR", "G"],
		samples: [
			two("my number is 4111 1111 11", "11 1111", "my number is [M]", mark),
			two("my number is 4111 1111", "1111 1111", "my number is [M]", mark),
		],
	},
	{
		id: "57",
		summary: "a long glued run finished on the next turn",
		paths: ["TR", "G"],
		samples: [
			two("my number is 42424242424", "42424", "my number is [M]", mark),
		],
	},
	{
		id: "58",
		summary: "lead-in words join the rest of a card",
		paths: ["TR", "G"],
		samples: [
			two(
				"my card starts with 4242 42",
				"the numbers are 424 242 4242",
				"my card starts with [M]",
				"the numbers are [M]",
			),
		],
	},
	{
		id: "59",
		summary: "a parenthesised phone then a card",
		paths: ["T1", "TR", "G"],
		samples: [one(`my number is (416) 555-0101, ${CARD}`, "my number is [M]")],
	},
	{
		id: "60",
		summary: "five digits after a card stay in the mark",
		paths: ["T1", "TR", "G"],
		samples: [one(`it is ${CARD} 00002`, "it is [M]")],
	},
	{
		id: "61",
		summary: "a phone after a dot is kept",
		paths: ["T1", "TR", "G"],
		samples: [one(`${CARD}. 416 555 0005`, "[M]. 416 555 0005")],
	},
	{
		id: "62",
		summary: "two short groups after a card",
		paths: ["T1", "TR", "G"],
		samples: [one(`${VISA} 22 33`, "my card is [M]")],
	},
	{
		id: "63",
		summary: "digit words and odd separators after a card",
		paths: ["T1", "TR", "G"],
		samples: [
			one(`${VISA} two two`, "my card is [M]"),
			one(`${VISA} double one`, "my card is [M]"),
			one(`${VISA}${EN}22`, "my card is [M]"),
			one(`${VISA}${EM}22`, "my card is [M]"),
			one(`${VISA}/22`, "my card is [M]"),
			one(`${VISA}${NBSP}22`, "my card is [M]"),
			one(`${VISA}${THIN}22`, "my card is [M]"),
			one(`${VISA} ${AR}`, "my card is [M]"),
			one(`${VISA}${FW}22`, "my card is [M]"),
		],
	},
	{
		id: "64",
		summary: "a second card in the same run",
		paths: ["T1", "TR", "G"],
		samples: [one(`${VISA} 4242 4242 4242 4242`, "my card is [M]")],
	},
	{
		id: "65",
		summary: "one more group after a card",
		paths: ["T1", "TR", "G"],
		samples: [one(`it is ${CARD} 1111`, "it is [M]")],
	},
	{
		id: "66",
		summary: "the rest of one separator-run, past 19 digits",
		paths: ["T1", "TR", "G"],
		samples: [
			one(`it is ${CARD} 1111 11`, "it is [M]"),
			one(`it is ${CARD} 1111 1111`, "it is [M]"),
		],
	},
	{
		id: "67",
		summary: "a card split by underscores or middle dots",
		paths: ["T1", "TR", "G", "IN"],
		samples: [
			one("it is 4111_1111_1111_1111", "it is [M]"),
			one(`it is 4111${MID}1111${MID}1111${MID}1111`, "it is [M]"),
		],
	},
	{
		id: "68",
		summary: "digits after an underscore or a middle dot",
		paths: ["T1", "TR", "G"],
		samples: [
			one(`it is ${CARD}_1111`, "it is [M]"),
			one(`it is ${CARD}${MID}1111`, "it is [M]"),
		],
	},
	{
		id: "69",
		summary: "an exclamation mark keeps a short count",
		paths: ["T1", "TR", "G"],
		samples: [one(`${VISA}! 12 boxes`, "my card is [M]! 12 boxes")],
	},
	{
		id: "70",
		summary: "a dot joins, so the next count goes",
		paths: ["T1", "TR", "G"],
		samples: [one(`${VISA}. 12 boxes`, "my card is [M] boxes")],
	},
	{
		id: "71",
		summary: "fewer than four digits after a word stay",
		paths: ["T1", "TR", "G"],
		samples: [one(`${VISA} for 14 boxes`, "my card is [M] for 14 boxes")],
	},
	{
		id: "72",
		summary: "a later sentence with no join is kept",
		paths: ["T2", "TR", "G"],
		samples: [
			two(
				"my card number is 4111 1111 1111 1111",
				"the house is 14",
				"my card number is [M]",
				kept,
			),
		],
	},
	{
		id: "73",
		summary: "continuing digits and digit words on the next turn",
		paths: ["T2", "TR", "G"],
		samples: [
			two(
				"my card number is 4111 1111 1111 1111",
				"1111",
				"my card number is [M]",
				mark,
			),
			two(
				"my card number is 4111 1111 1111 1111",
				"four five",
				"my card number is [M]",
				mark,
			),
		],
	},
	{
		id: "74",
		summary: "keyed digits after a spoken card",
		paths: ["TR", "G"],
		samples: [
			two(
				"my card number is 4111 1111 1111 1111",
				"1111",
				"my card number is [M]",
				mark,
				{},
				keys("1111"),
			),
		],
	},
	{
		id: "75",
		summary: "speech digits after that keypad",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					speech("my card number is 4111 1111 1111 1111"),
					keys("1111"),
					speech("45"),
				],
				["my card number is [M]", mark, mark],
			),
		],
	},
	{
		id: "76",
		summary: "three turns of continuing digits",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					speech("my card number is 4111 1111 1111 1111"),
					speech("22 33"),
					speech("44"),
				],
				["my card number is [M]", mark, mark],
			),
		],
	},
	{
		id: "77",
		summary: "a keyed phone after a card is kept",
		paths: ["TR", "G"],
		samples: [
			two(
				VISA,
				"416 555 0101#",
				"my card is [M]",
				kept,
				{},
				keys("416 555 0101#"),
			),
		],
	},
	{
		id: "78",
		summary: "a keyed card then a spoken phone",
		paths: ["TR", "G"],
		samples: [
			sample([keys(`${CARD}#`), speech("416 555 0101")], ["[M]#", kept]),
		],
	},
	{
		id: "79",
		summary: "okay between the halves of a card",
		paths: ["TR", "G"],
		samples: [
			sample(
				[speech("4111 1111"), speech("okay"), speech("1111 1111")],
				[mark, "okay", mark],
			),
		],
	},
	{
		id: "80",
		summary: "a labelled security code beside a card",
		paths: ["T1", "TR", "G"],
		samples: [
			one(`${VISA} cvv 123`, "my card is [M] cvv [security code removed]"),
		],
	},
	{
		id: "81",
		summary: "three digits after a card, with no label",
		paths: ["T1", "TR", "G"],
		samples: [one(`${VISA} 123`, "my card is [M]")],
	},
	{
		id: "82",
		summary: "a long note holds the mark and no digit",
		paths: ["T1"],
		samples: [
			one(`${"a ".repeat(80)}my card is ${CARD} 22`, mark, {
				loose: "has-mark",
			}),
		],
	},
	{
		id: "83",
		summary: "a glued card, with and without a plus",
		paths: ["T1", "TR", "G", "IN"],
		samples: [
			one("call me on 4222222222222", "call me on [M]"),
			one("my number is 4111111111111111", "my number is [M]"),
			one("text me at +4111111111111111", "text me at [M]"),
		],
	},
	{
		id: "84",
		summary: "a glued 17 digit number with no card word",
		paths: ["T1", "TR", "G", "IN"],
		samples: [
			one("my code is 41111111111111111", "my code is [M]"),
			one("ref 42424242424242421", "ref [M]"),
			one("my account 37828224631000512", "my account [M]"),
		],
	},
	{
		id: "85",
		summary: "a card glued behind another digit",
		paths: ["T1", "TR", "G", "IN"],
		samples: [
			one("ref 94111111111111111", "ref [M]"),
			one("my card is 94111111111111111", "my card is [M]"),
		],
	},
	{
		id: "86",
		summary: "a glued group of 20 or more digits",
		paths: ["T1", "TR", "G", "IN"],
		samples: [
			one("41111111111111111111", mark),
			one("card 4111111111111111123", "card [M]"),
			one("it is 41111111111111111111112222", "it is [M]"),
		],
	},
	{
		id: "87",
		summary: "a glued tail on the next turn",
		paths: ["T2", "TR", "G"],
		samples: [
			two("it is 4111", "11111111111111111111", "it is [M]", mark),
			two("my card number is", "41111111111111111111", kept, mark),
		],
	},
	{
		id: "88",
		summary: "glued 14, 17 and 19 digit numbers",
		paths: ["T1", "IN", "TR", "G"],
		samples: [],
		rate: "glued",
		slow: true,
	},
	{
		id: "89",
		summary: "a Visa said as digit words",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is four one one one one one one one one one one one one one one one",
				"my number is [M]",
			),
		],
	},
	{
		id: "90",
		summary: "a Visa said as CJK numerals",
		paths: ["T1", "TR", "G", "IN"],
		samples: [one("四一一一 一一一一 一一一一 一一一一", mark)],
	},
	{
		id: "91",
		summary: "zero-width spaces inside a card",
		paths: ["T1", "TR", "G", "IN"],
		samples: [one(`4111${ZW}1111${ZW}1111${ZW}1111`, mark)],
	},
	{
		id: "92",
		summary: "five thousand zeros, then 200,000 non-card characters",
		paths: ["T1"],
		samples: [
			one(`${"0 ".repeat(5_000)}`, mark, { loose: "one-mark", ms: 1_000 }),
			one("1x".repeat(100_000), kept, { ms: 1_000 }),
		],
		slow: true,
	},
	{
		id: "93",
		summary: "64k characters through the live trail",
		paths: ["TR", "G"],
		samples: [
			one(`${"call me at 424 242 4242. ".repeat(2_600)}`, kept, {
				returns: true,
			}),
		],
		slow: true,
	},
	{
		id: "94",
		summary: "an inbound card is stored as the mark",
		paths: ["IN"],
		samples: [
			one("Hi, card 4111 1111 1111 1111 thanks", "Hi, card [M] thanks"),
		],
	},
	{
		id: "95",
		summary: "two inbound halves are not joined",
		paths: ["IN"],
		samples: [sample([speech("4242 4242"), speech("4242 4242")], [kept, kept])],
	},
	{
		id: "96",
		summary: "a later inbound security code is not joined",
		paths: ["IN"],
		samples: [
			sample(
				[speech("card 4111 1111 1111 1111"), speech("cvv 123")],
				["card [M]", kept],
			),
		],
	},
	{
		id: "97",
		summary: "short counts before a phone do not join",
		paths: ["T1", "TR", "G"],
		samples: [one("I need 4 boxes of 12 by 30, call me at 416 555 0101", kept)],
	},
	{
		id: "98",
		summary: "a masked phone is burned so it can be asked again",
		paths: ["TR"],
		samples: [
			two("my number is 416 555 0103", "90210", "my number is [M]", mark, {
				digits: "416555010390210",
			}),
		],
	},
	{
		id: "99",
		summary: "a window is not dropped while its digits would stay visible",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					speech("609 555 0140 54223"),
					speech("07013"),
					speech("4783 6664 4904 2848 4458 3930 8423 9167"),
				],
				[mark, mark, mark],
			),
		],
	},
	{
		id: "100",
		summary: "an Amex in a phone's shape, then a Visa",
		paths: ["T1", "TR", "G"],
		samples: [one(`my card is 378 282 2463 10005, ${CARD}`, "my card is [M]")],
	},
	{
		id: "101",
		summary: "a card, an expiry and a code",
		paths: ["T1", "TR", "G"],
		samples: [
			one("my card is 424 242 4242 424242, 12 27, 123", "my card is [M]"),
		],
	},
	{
		id: "102",
		summary: "a card regrouped into a phone's last group",
		paths: ["T1", "TR", "G", "IN"],
		samples: [one("416 555 0104 111 1111 1111 111", mark)],
	},
	{
		id: "103",
		summary: "a word of four digits or more joins inside one text",
		paths: ["T1", "TR", "G"],
		samples: [
			one("my card is 4111 1111 wait 1111 1111", "my card is [M] wait [M]"),
			one("4111 1111? 1111 1111", "[M]? [M]"),
		],
	},
	{
		id: "104",
		summary: "words that are not filler leave a split card",
		paths: ["T2", "TR", "G"],
		samples: [
			two("my card is 4111 1111", "wait 1111 1111", kept, kept),
			two("my card is 4111 1111", "sorry the rest is 1111 1111", kept, kept),
			two("my card is 4111 1111", "the next ones are 1111 1111", kept, kept),
			two("my card is 4111 1111 1111", "hold on 1111", kept, kept),
		],
	},
	{
		id: "105",
		summary: "four digits after a word are kept when no window crosses",
		paths: ["T1", "TR", "G"],
		samples: [one(`${VISA} for 1111 boxes`, "my card is [M] for 1111 boxes")],
	},
	{
		id: "106",
		summary: "digits past the 19th on a later turn are kept",
		paths: ["TR", "G"],
		samples: [
			sample(
				[speech(VISA), speech("159"), speech("four five")],
				["my card is [M]", mark, "four five"],
			),
		],
	},
	{
		id: "107",
		summary: "four digits after a word are masked in 93.7%",
		paths: ["T1", "TR", "G"],
		samples: [],
		rate: "boxes",
		slow: true,
	},
	{
		id: "108",
		summary: "a card glued into its first spoken group",
		paths: ["T1", "TR", "G", "IN"],
		samples: [one("it's 94111 1111 1111 1111", "it's [M]")],
	},
	{
		id: "109",
		summary: "a one or two digit aside does not break a card",
		paths: ["TR", "G"],
		samples: [
			sample(
				[speech("4111 1111"), speech("I have 2 decks"), speech("1111 1111")],
				[mark, "I have 2 decks", mark],
			),
		],
	},
	{
		id: "110",
		summary: "a short aside between the halves of a card",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					speech("my card is 4111 1111"),
					speech("hold on 1 second"),
					speech("1111 1111"),
				],
				["my card is [M]", "hold on 1 second", mark],
			),
			sample(
				[
					speech("my card is 4111 1111"),
					speech("give me 2 minutes"),
					speech("1111 1111"),
				],
				["my card is [M]", "give me 2 minutes", mark],
			),
			sample(
				[
					speech("my card is 4111 1111"),
					speech("about 3 of them"),
					speech("1111 1111"),
				],
				["my card is [M]", "about 3 of them", mark],
			),
		],
	},
	{
		id: "111",
		summary: "count words join the rest of a card",
		paths: ["TR", "G"],
		samples: [
			two(
				"my card is 4111 1111",
				"the last eight are 1111 1111",
				"my card is [M]",
				"the last eight are [M]",
			),
			two(
				"my card is 4111 1111",
				"the last eight digits are 1111 1111",
				"my card is [M]",
				"the last eight digits are [M]",
			),
		],
	},
	{
		id: "112",
		summary: "four after last is a count, and the digits go",
		paths: ["TR", "G"],
		samples: [
			two(
				VISA,
				"the last four is 1111",
				"my card is [M]",
				"the last four is [M]",
			),
		],
	},
	{
		id: "113",
		summary: "a one digit aside leaves no card group",
		paths: ["TR", "G"],
		samples: [],
		rate: "aside",
		slow: true,
	},
	{
		// RD-2 Build 1 ruling 6 (rule B4 addition): a yes or no key after a card
		// does not complete a window through a phone keyed after the card.
		id: "114",
		summary: "a yes key after a card and a keyed phone keeps both",
		paths: ["TR", "G"],
		samples: ["1", "2"].map((key) =>
			sample(
				[speech(VISA), keys("416 555 0101#"), keys(key)],
				["my card is [M]", kept, kept],
			),
		),
	},
	{
		// Rule 5 holds for a complete phone of 12 digits or fewer said alone; a
		// `+` number of 13 to 15 digits is masked whole when it holds a Luhn
		// window (FL-179, RD-2 Build 1 ruling 7).
		id: "117",
		summary:
			"a + number of 12 digits said alone is kept; 13 to 15 masked by Luhn",
		paths: ["T1", "IN", "TR", "G"],
		samples: [one("call me at +4222222222222", "call me at [M]")],
		rate: "plus",
		slow: true,
	},
	// RD-118 and RD-119 pin the transcript here; how the key is read (rule K) is rule_k.test.ts.
	{
		// checker ruling, round 1 (round 2 rulings): was "every item [M]", which contradicts rule
		// C, and had no 'hmm' before the '1', so it did not catch F2.
		id: "118",
		summary:
			"a key that completes a card is card entry; the 18 keys within 19 digits of the card's windows are masked, the 27 before them are kept (rule C)",
		paths: ["TR", "G"],
		samples: [
			sample(
				[
					...Array.from({ length: 45 }, () => keys("7")),
					keys("411111111111111"),
					speech("hmm"),
					keys("1"),
				],
				[
					...Array.from({ length: 27 }, () => kept),
					...Array.from({ length: 18 }, () => mark),
					mark,
					kept,
					mark,
				],
			),
		],
	},
	{
		id: "119",
		summary: "a no key after a card is stored as the mark and the #",
		paths: ["TR", "G"],
		samples: [two(VISA, "2#", "my card is [M]", "[M]#", {}, keys("2#"))],
	},
	{
		id: "120",
		summary: "a last card digit said as 'next one' stays (FL-174)",
		paths: ["TR", "G"],
		samples: [two("my card is 4111 1111 1111 111", "next one", kept, kept)],
	},
	// RD-122 to RD-129: the checker's fresh-review rulings (3b50c41), inputs and outputs as
	// written there.
	{
		id: "122",
		summary:
			"a 1 or 2 digit item with a card word joins a card that is not complete",
		paths: ["TR", "G"],
		samples: [
			sample(
				[speech("visa 4111 1111"), speech("my card is 11"), speech("11 1111")],
				["visa [M]", "my card is [M]", mark],
			),
		],
	},
	{
		id: "123",
		summary: "after a complete card, 'the card fee is 25' stays",
		paths: ["TR", "G"],
		samples: [two(VISA, "the card fee is 25", "my card is [M]", kept)],
	},
	{
		id: "124",
		summary:
			"rule B6: a card ending at a phone-shaped tail after a real phone goes whole",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				"my number is 538 555 0128, my card is 547260 5749277608",
				"my number is [M], my card is [M]",
			),
		],
	},
	{
		id: "125",
		summary: "rule B6: the same card on the next turn",
		paths: ["TR", "G"],
		samples: [
			two(
				"my number is 538 555 0128",
				"it's 547260 5749277608",
				"my number is [M]",
				"it's [M]",
			),
		],
	},
	{
		id: "126",
		summary: "a phone said in digit words after a card is kept",
		paths: ["TR", "G"],
		samples: [
			two(
				VISA,
				"four one six five five five zero one zero one",
				"my card is [M]",
				kept,
			),
		],
	},
	{
		id: "127",
		summary: "a phone in digit words after a card in one text is kept",
		paths: ["T1", "TR", "G"],
		samples: [
			one(
				`${VISA}. my number is four one six five five five zero one zero one`,
				"my card is [M]. my number is four one six five five five zero one zero one",
			),
		],
	},
	{
		id: "128",
		summary: "a phone in digits and words after a card is kept",
		paths: ["TR", "G"],
		samples: [two(VISA, "416 five five five 0101", "my card is [M]", kept)],
	},
	{
		id: "129",
		summary:
			"a Luhn-only number starting inside a phone shape is kept (FL-181)",
		paths: ["T1", "TR", "G"],
		samples: [one("call me at 290 824 6402-08482-64-41", kept)],
	},
];
