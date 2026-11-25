// S-2 (security review of 2026-11-25, High). What stands between two digits is matched by an
// expression with a repeat inside a repeat: 2,000 characters (what the site's chat accepts) hold
// the process for many seconds. The bounds are generous (the bug takes 7 to 40 seconds, a linear
// match a few milliseconds), so that a loaded machine does not fail them. The second group pins
// what counts as one run of digits, which must not change.
import { describe, expect, test } from "vitest";
import {
	DIGIT_WORD,
	digitRuns,
	MAX_GAP_CHARS,
	WORD_DIGIT,
} from "../../../src/domain/safety/digit_runs.js";
import { CardScreen } from "../../../src/domain/safety/index.js";
import {
	cardCall,
	PHONE,
	PHONE_SPOKEN,
	speak,
} from "../receptionist/card_parts_support.js";

const ROOM = 300_000;
const PURE_MS = 3_000;
const TURN_MS = 10_000;

const full = (unit: string) => unit.repeat(Math.floor(2_000 / unit.length));
const HOSTILE: [string, string][] = [
	["23 dots", full(`1${".".repeat(23)}x`)],
	["23 spaces", full(`1${" ".repeat(23)}x`)],
	["commas and spaces", full(`1${", ".repeat(11)}x`)],
	["marks", full(`1${"!?".repeat(11)}x`)],
	["words and spaces", full(`1 and${" ".repeat(19)}x`)],
	["digits said as words", full(`one${".".repeat(23)}x`)],
];

function ms(work: () => void): number {
	const from = performance.now();
	work();
	return performance.now() - from;
}

describe("S-2: 2,000 characters never hold the process", () => {
	test.each(HOSTILE)(
		"%s: reading the digits",
		(_, text) => {
			expect(text.length).toBeLessThanOrEqual(2_000);
			expect(ms(() => digitRuns(text))).toBeLessThan(PURE_MS);
		},
		ROOM,
	);

	test.each(HOSTILE)(
		"%s: the screen every caller input passes, with a live number before it",
		(_, text) => {
			const screen = new CardScreen();
			screen.push(0, `my card is ${PHONE_SPOKEN}`, "speech");
			expect(ms(() => screen.push(1, text, "speech"))).toBeLessThan(PURE_MS);
		},
		ROOM,
	);

	test.each(HOSTILE.slice(0, 2))(
		"%s: a whole turn",
		async (_, text) => {
			const call = await cardCall();
			try {
				await call.give(speak("I need a deck"));
				const from = performance.now();
				await call.give(speak(text));
				expect(performance.now() - from).toBeLessThan(TURN_MS);
			} finally {
				await call.close();
			}
		},
		ROOM,
	);
});

/** The rule as it is (a copy): one gap is marks, spaces, separator words and fillers only. */
const SAME_RUN =
	/^(?:[\s.,/\-!?]+|\b(?:dash|hyphen|slash|dot|and|then|space|comma|uh|um|er|ah|hmm)\b\s*)*$/i;

/** A small seeded generator (mulberry32): the same cases on every run. */
function seeded(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), state | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const MARKS = [" ", " ", ",", ".", "-", "/", "!", "?", "\n"];
const JOINERS =
	"dash hyphen slash dot and then space comma uh um er ah hmm And UM";
const WORDS = "is the deck by feet android dotted my to call x sandy umm";

describe("S-2: what counts as one run of digits is unchanged", () => {
	test("5,000 ordinary sentences: digits join across exactly the same gaps", () => {
		const random = seeded(20261125);
		const pick = <T>(list: readonly T[]): T =>
			list[Math.floor(random() * list.length)] as T;
		const numbers = () =>
			random() < 0.4
				? pick(DIGIT_WORD.split("|"))
				: Array.from({ length: 1 + Math.floor(random() * 5) }, () =>
						Math.floor(random() * 10),
					).join("");
		const marks = (most: number) =>
			Array.from({ length: Math.floor(random() * (most + 1)) }, () =>
				pick(MARKS),
			).join("");
		const gap = (): string => {
			const parts: string[] = [marks(3)];
			const count = Math.floor(random() * 4);
			for (let i = 0; i < count; i++)
				parts.push(
					pick((random() < 0.7 ? JOINERS : WORDS).split(" ")),
					marks(2),
				);
			const text = parts.join("");
			return text === "" ? " " : text;
		};
		let joins = 0;
		let breaks = 0;
		for (let i = 0; i < 5_000; i++) {
			let text = numbers();
			const count = 1 + Math.floor(random() * 5);
			for (let n = 0; n < count; n++) text += gap() + numbers();
			const runs = digitRuns(text);
			const tokens = runs.flatMap((run) => [...run.tokens]);
			for (const run of runs)
				expect(run.digits, text).toBe(run.tokens.map((t) => t.digits).join(""));
			const firsts = new Set(runs.map((run) => run.tokens[0]?.start));
			for (let t = 1; t < tokens.length; t++) {
				const before = tokens[t - 1];
				const token = tokens[t];
				if (before === undefined || token === undefined) continue;
				const between = text.slice(before.end, token.start);
				const same = between.length <= MAX_GAP_CHARS && SAME_RUN.test(between);
				if (same) joins++;
				else breaks++;
				expect(!firsts.has(token.start), JSON.stringify(text)).toBe(same);
			}
		}
		// The cases reach both answers, many times.
		expect(joins).toBeGreaterThan(2_000);
		expect(breaks).toBeGreaterThan(2_000);
	});

	test.each([
		["416 555 0123", [PHONE]],
		["416-555-0123", [PHONE]],
		["four one six, uh, five five five and zero one two three", [PHONE]],
		["416 dash 555 dot 0123", [PHONE]],
		["416 and android 555", ["416", "555"]],
		["416 by 555", ["416", "555"]],
		["double four one", ["441"]],
		[`1${".".repeat(MAX_GAP_CHARS)}2`, ["12"]],
		[`1${".".repeat(MAX_GAP_CHARS + 1)}2`, ["1", "2"]],
		["1 and then 2", ["12"]],
		["1and2", ["12"]],
	])("%j is read as %j", (text, digits) => {
		expect(digitRuns(text).map((run) => run.digits)).toEqual(digits);
	});

	test("every digit word is its digit", () => {
		for (const [word, digit] of Object.entries(WORD_DIGIT))
			expect(digitRuns(word).map((run) => run.digits)).toEqual([digit]);
	});
});
