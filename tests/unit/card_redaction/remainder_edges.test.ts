// D-126 edge review. After a mark, a digit run the masked window touches or that continues
// it is masked too: spaces, dashes, dots, digit words and full-width digits, in one text, across
// turns, and in the live trail. FL-157 (a phone masked with a ZIP), FL-158 (one inbound text at a
// time) and FL-170 (a glued 14 to 19 digit group with no card word) are named limits and are not
// pinned. Published test cards and 555 numbers only.
//
// Judged, and pinned below: a dot joins, so "1111. 12 boxes" loses the 12. "!" is not a joiner in
// the rule, so that count stays on the redactor and the screen, as "for 14 boxes" does. The
// provider guard is stricter there and is not pinned.
import { expect, test } from "vitest";
import {
	CardScreen,
	CARD_REDACTION_MARK as MARK,
	redactCardNumbers,
} from "../../../src/domain/safety/index.js";
import { guardCallerCardTexts } from "../../../src/receptionist/provider_card_guard.js";

const CARD = "4111 1111 1111 1111";
const EN = "\u2013";
const EM = "\u2014";
const MID = "\u00b7";
const NBSP = "\u00a0";
const THIN = "\u2009";

type Kind = "speech" | "keypad";
type Input = readonly [text: string, kind: Kind];

function screened(inputs: readonly Input[]): string[] {
	const screen = new CardScreen();
	const kept = new Map<number, string>();
	inputs.forEach(([text, kind], seq) => {
		const out = screen.push(seq, text, kind);
		kept.set(seq, out.text);
		for (const item of out.burned) kept.set(item.seq, item.text);
	});
	return [...kept.values()];
}

function guarded(inputs: readonly Input[]): string[] {
	return guardCallerCardTexts(
		inputs.map(([text, kind]) => ({
			role: "user" as const,
			text: kind === "keypad" ? `[keypad: caller pressed ${text}]` : text,
		})),
	).map((message) => ("text" in message ? message.text : ""));
}

/** One spoken text on every path. */
function held(text: string): [string, string, string] {
	return [
		redactCardNumbers(text).text,
		screened([[text, "speech"]])[0] ?? "",
		guarded([[text, "speech"]])[0] ?? "",
	];
}

test.each([
	["two short groups", `my card is ${CARD} 22 33`],
	["digit words", `my card is ${CARD} two two`],
	["double one", `my card is ${CARD} double one`],
	["an en dash", `my card is ${CARD}${EN}22`],
	["an em dash", `my card is ${CARD}${EM}22`],
	["a slash", `my card is ${CARD}/22`],
	["a no-break space", `my card is ${CARD}${NBSP}22`],
	["a thin space", `my card is ${CARD}${THIN}22`],
	["Arabic-Indic digits", `my card is ${CARD} ٢٢`],
	["a full-width slash", `my card is ${CARD}\uFF0F22`],
])("continued across %s is masked", (_label, text) => {
	for (const [path, out] of [
		["redactCardNumbers", held(text)[0]],
		["CardScreen", held(text)[1]],
		["the provider guard", held(text)[2]],
	] as const)
		expect(out, path).toBe(`my card is ${MARK}`);
});

test("a second card in the same run is masked", () => {
	const text = `my card is ${CARD} 4242 4242 4242 4242`;
	for (const out of held(text)) expect(out, out).toBe(`my card is ${MARK}`);
});

test("a phone, a card and the digits after it are one mark", () => {
	const text = "call me at 416 555 0108 4111 1111 1111 1111 22";
	for (const out of held(text)) expect(out, out).toBe(`call me at ${MARK}`);
});

test("three turns of continuing digits leave none", () => {
	const inputs: Input[] = [
		[`my card number is ${CARD}`, "speech"],
		["22 33", "speech"],
		["44", "speech"],
	];
	expect(screened(inputs)).toEqual([`my card number is ${MARK}`, MARK, MARK]);
	expect(guarded(inputs)).toEqual([`my card number is ${MARK}`, MARK, MARK]);
});

test("a long note still masks the card and the digits after it", () => {
	const text = `${"a ".repeat(80)}my card is ${CARD} 22`;
	for (const out of held(text)) {
		expect(out, out).toContain(MARK);
		expect(out, out).not.toMatch(/\d/);
	}
});

test("a dot joins, so a count in the next sentence is not kept", () => {
	// "12" is joined by the dot. The word after it is not a digit and stays.
	const text = `my card is ${CARD}. 12 boxes`;
	for (const out of held(text))
		expect(out, out).toBe(`my card is ${MARK} boxes`);
});

test("an exclamation mark is not a joiner, so the count stays", () => {
	// The rule names spaces, dashes, dots, digit words and full-width digits. "!" is none of
	// those, so this is the same as "for 14 boxes". The provider guard also masks the count; that
	// stricter pass is allowed and is not pinned.
	const text = `my card is ${CARD}! 12 boxes`;
	const expected = `my card is ${MARK}! 12 boxes`;
	expect(redactCardNumbers(text).text).toBe(expected);
	expect(screened([[text, "speech"]])).toEqual([expected]);
});

test("a card split by underscores reaches the redactor", () => {
	const text = "it is 4111_1111_1111_1111";
	const [redacted, screen, guard] = held(text);
	expect(redacted, redacted).toContain(MARK);
	expect(redacted, redacted).not.toMatch(/\d/);
	expect(screen, screen).not.toMatch(/\d/);
	expect(guard, guard).not.toMatch(/\d/);
});

test("a card split by middle dots reaches the redactor", () => {
	const text = `it is 4111${MID}1111${MID}1111${MID}1111`;
	const [redacted, screen, guard] = held(text);
	expect(redacted, redacted).toContain(MARK);
	expect(redacted, redacted).not.toMatch(/\d/);
	expect(screen, screen).not.toMatch(/\d/);
	expect(guard, guard).not.toMatch(/\d/);
});

test("digits after an underscore stay beside the mark", () => {
	const text = `it is ${CARD}_1111`;
	const [redacted, screen, guard] = held(text);
	for (const out of [redacted, screen, guard]) {
		expect(out, out).toContain(MARK);
		expect(out, out).not.toMatch(/\d/);
	}
});

test("digits after a middle dot stay beside the mark", () => {
	const text = `it is ${CARD}${MID}1111`;
	const [redacted, screen, guard] = held(text);
	for (const out of [redacted, screen, guard]) {
		expect(out, out).toContain(MARK);
		expect(out, out).not.toMatch(/\d/);
	}
});

test("keypad digits after a spoken card are left beside the mark", () => {
	const inputs: Input[] = [
		[`my card number is ${CARD}`, "speech"],
		["1111", "keypad"],
	];
	const screen = screened(inputs);
	const guard = guarded(inputs);
	expect(screen[0], screen[0]).toContain(MARK);
	expect(screen[0]).not.toMatch(/\d/);
	expect(screen[1], screen[1]).toContain(MARK);
	expect(screen[1], screen[1]).not.toMatch(/\d/);
	expect(guard[1], guard[1]).toContain(MARK);
	expect(guard[1], guard[1]).not.toMatch(/\d/);
});

test("speech digits after that keypad are left beside the mark", () => {
	const inputs: Input[] = [
		[`my card number is ${CARD}`, "speech"],
		["1111", "keypad"],
		["45", "speech"],
	];
	for (const out of [screened(inputs), guarded(inputs)]) {
		expect(out[0], out[0]).toContain(MARK);
		expect(out[0]).not.toMatch(/\d/);
		expect(out[2], out[2]).toContain(MARK);
		expect(out[2], out[2]).not.toMatch(/\d/);
	}
});
