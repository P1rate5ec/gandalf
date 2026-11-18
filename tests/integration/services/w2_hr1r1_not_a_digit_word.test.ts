// H1R-3 (High, older than the lane; fix round 1, the coordinator's ruling F3): a word that is not
// a digit word is never read as digits. The fallback's spoken-number parser (`extractDigits`)
// reads only its own digit words (zero, oh, one to nine); a word that names an inherited property
// of a plain object ("constructor") is a word like any other. A read-back is never offered for a
// candidate that is not made of digits. Proved at the parser, and through a real fallback call in
// both modes (spool mode then replayed; the database up with the model down), each answer
// against a control answer with no digit word in its place ("hello there", "hello", "builder"):
// the same prompts, the same captured fields, the same contact and tasks. In every run: no stored
// field, read-back, task or audit payload holds "function" or "native code"; the assistant never
// says "I have ." with nothing after "have"; no task says a number is confirmed when none was
// captured. The other inherited names ("toString", "valueOf", "hasOwnProperty", "__proto__")
// do not hit today; they are pinned so that they never do.
import { afterEach, describe, expect, test } from "vitest";
import {
	extractDigits,
	FallbackConversation,
} from "../../../src/receptionist/fallback_mode.js";
import { CANADA } from "./w2_13r4_support.js";
import {
	closeHarnesses,
	confirmedClaims,
	emptyReadBacks,
	type FallbackRun,
	fallbackRun,
	functionTextIn,
	holdsAPhone,
	MODES,
	type Mode,
	withWord,
} from "./w2_hr1r1_support.js";

afterEach(closeHarnesses);

const INHERITED = ["toString", "valueOf", "hasOwnProperty", "__proto__"];

describe("H1R-3: extractDigits reads only its own digit words", () => {
	test('F3 (control) "hello there" holds no digit', () => {
		expect(extractDigits("hello there")).toBe("");
	});

	for (const text of ["constructor", "Constructor", "I am a constructor"])
		test(`F3 "${text}" holds no digit, as "hello there"`, () => {
			expect(extractDigits(text)).toBe(extractDigits("hello there"));
			expect(extractDigits(text)).toBe("");
		});

	test('F3 (control) "four one six hello five five five" reads 416555', () => {
		expect(extractDigits("four one six hello five five five")).toBe("416555");
	});

	test('F3 "four one six constructor five five five" reads 416555, as its control', () => {
		expect(extractDigits("four one six constructor five five five")).toBe(
			"416555",
		);
	});

	for (const word of INHERITED)
		test(`F3 PIN "${word}" alone and between digit words is read as no digit`, () => {
			expect(extractDigits(word)).toBe("");
			expect(extractDigits(`four one six ${word} five five five`)).toBe(
				"416555",
			);
		});

	// M31 (review): the NAME cut must read only own digit words too. "constructor" next to one
	// digit word is not a run of two digit words, so the whole name stays; a cut that looked the
	// word up on a plain object would see a run and keep only "Ana".
	test('F3 PIN (M31) the name cut reads only digit words: "Ana constructor nine Lopez" keeps its whole name', () => {
		const f = new FallbackConversation({
			caller_id: null,
			default_country: "CA",
		});
		f.start("sorry");
		f.handle({ kind: "speech", text: "Ana constructor nine Lopez" });
		expect(f.captured().name).toBe("Ana constructor nine Lopez");
	});

	test("F3 every result of the parser is made of digits only", () => {
		for (const text of [
			"constructor",
			"four one six constructor five five five",
			"Juan, I'm a constructor",
			...INHERITED,
		])
			expect(extractDigits(text), text).toMatch(/^\d*$/);
	});
});

/** The invariants every run keeps, whatever the answer. */
function expectClean(run: FallbackRun, label: string): void {
	expect
		.soft(functionTextIn(run), `${label}: "function" or "native code" stored`)
		.toEqual([]);
	expect
		.soft(emptyReadBacks(run), `${label}: a read-back of nothing`)
		.toEqual([]);
	if (!holdsAPhone(run))
		expect
			.soft(
				confirmedClaims(run),
				`${label}: a task says a number is confirmed, none captured`,
			)
			.toEqual([]);
}

interface Pair {
	label: string;
	/** The answers with WORD in the place under test. */
	answers: (word: string) => string[];
	word: string;
	control: string;
	/** The word is part of the captured name, so it is replaced by a placeholder in both runs. */
	echoed?: true;
}

const PAIRS: Pair[] = [
	{
		label: 'the number answer is "constructor" alone',
		answers: (w) => ["Ana", "no", w, "yes"],
		word: "constructor",
		control: "hello there",
	},
	{
		label: 'the number answer holds "constructor" between digit words',
		answers: (w) => [
			"Ana",
			"no",
			`four one six ${w} five five five`,
			// A turn between: the next number joined to these six digits would be card-shaped.
			"hmm let me think",
			"four one six five five five zero one eight eight",
			"yes",
		],
		word: "constructor",
		control: "hello",
	},
	{
		label: 'the name answer is "Juan, I\'m a constructor"',
		answers: (w) => [`Juan, I'm a ${w}`, "no", "416 555 0188", "yes"],
		word: "constructor",
		control: "builder",
		echoed: true,
	},
	{
		label: 'the caller-ID choice answer is "constructor"',
		answers: (w) => ["Ana", w, "no", "416 555 0188", "yes"],
		word: "constructor",
		control: "hello there",
	},
];

async function pairOf(mode: Mode, pair: Pair, word: string) {
	const run = await fallbackRun(mode, pair.answers(word), CANADA);
	const control = await fallbackRun(mode, pair.answers(pair.control), CANADA);
	return { run, control };
}

describe("H1R-3 through a real fallback call: a word that is not a digit word is handled as its control", () => {
	for (const mode of MODES)
		for (const pair of PAIRS)
			test(`F3 ${mode}, ${pair.label}: the same prompts, captured fields, contact and tasks as "${pair.control}"; nothing stored holds function text; no empty read-back`, async () => {
				const { run, control } = await pairOf(mode, pair, pair.word);
				expectClean(control, `control "${pair.control}"`);
				expectClean(run, `"${pair.word}"`);
				if (pair.echoed)
					expect(
						withWord(run, pair.word),
						"the run against its control",
					).toEqual(withWord(control, pair.control));
				else expect(run, "the run against its control").toEqual(control);
			});

	for (const mode of MODES)
		test(`F3 ${mode}, the name answer "Juan, I'm a constructor" captures the name as today and no phone`, async () => {
			const run = await fallbackRun(mode, ["Juan, I'm a constructor"], CANADA);
			expect
				.soft(
					run.contacts.map((c) => c.name),
					"the contact's name",
				)
				.toEqual(["Juan, I'm a constructor"]);
			expect
				.soft(
					run.contacts.map((c) => [c.e164, c.raw]),
					"no phone from the name answer",
				)
				.toEqual([[null, null]]);
			expect
				.soft(
					run.captured.map((c) => {
						const k = c as Record<string, unknown>;
						return [k.phone_e164 ?? null, k.phone_raw ?? null];
					}),
					"no phone in a spool record",
				)
				.toEqual(run.captured.map(() => [null, null]));
			expectClean(run, "name answer");
		});

	for (const mode of MODES)
		test(`F3 PIN ${mode}, the other inherited names as the number answer are handled as "hello there"`, async () => {
			const answers = (w: string) => ["Ana", "no", w, "yes"];
			const control = await fallbackRun(mode, answers("hello there"), CANADA);
			expectClean(control, "control");
			for (const word of INHERITED) {
				const run = await fallbackRun(mode, answers(word), CANADA);
				expectClean(run, word);
				expect.soft(run, `"${word}" against its control`).toEqual(control);
			}
		});
});
