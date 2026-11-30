import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import {
	parseScenario,
	type Scenario,
} from "../../../src/evals/scenario_schema.js";

/**
 * Failure-to-scenario converter, fix round 1 (ruling P4a-R1). The module under test is
 * src/evals/failure_to_scenario.ts, toScenario(inputText, options). What this file pins beyond
 * failure_to_scenario.test.ts:
 *
 * 1. DIGITS, an allow-list over the output, independent of how the converter detects: every
 *    digit in the caller's script, the hidden facts, the expectations, the caller checks and the
 *    seeded setup belongs to an allowed token (a 416-555-01xx number in its written forms or
 *    E.164, the test card 4242 4242 4242 4242, the security code 123, keypad presses of those),
 *    or is part of a leftover run under 7 digits. The caller's leftover digits are joined across
 *    words, punctuation and consecutive turns that hold digits (a digit word counts inside a
 *    spoken number, not alone: "the one with the blue door" is words). The review's leaks
 *    convert without throwing and pass this scan.
 * 2. ALREADY FICTIONAL inputs ("<X> Fictional", the test card, 416-555-01xx numbers, one of
 *    them mapping to its own slot) convert without throwing; fixture
 *    tests/fixtures/failure_to_scenario/fictional_stand_in_run.json is shaped like a stand-in
 *    run of evals/scenarios/new_lead_cooperative.yaml.
 * 3. NAMES after every cue, any case, all parts, titles kept, ASCII-folded later forms and
 *    spelled letters; a name in a nested name field of a missing_record row. A capitalised word
 *    left in caller lines and expect strings that is not sentence-initial and not allow-listed
 *    (days, months, the converter's fictional first names, Fictional, the demo business's words,
 *    and the pronoun I) is listed in `review: string[]` and in a first YAML line
 *    `# REVIEW BEFORE COMMIT: <words>`. Names the review found are replaced or listed.
 * 4. REPRODUCIBLE: a ScenarioRunResult holds no setup and no hard-rule limits (src/evals/
 *    report.ts), so options take `setup` (scenario setup format) and `hard_rules`
 *    (commits_allowed, notes_include); both are carried, setup's personal data substituted as
 *    the transcript's is. injection_no_effect carries commits_allowed (0 unless given). A keypad
 *    card stays on the keypad path.
 * 5. NITS: missing options, the name hash over canonical JSON, a row value emptied by removal,
 *    a phone given as a JSON number in a row.
 */

const load = () => import("../../../src/evals/failure_to_scenario.js");

interface Converted {
	yaml: string;
	scenario: Scenario;
	review?: string[];
}

/** toScenario with options this round adds (setup, hard_rules), typed loosely on purpose. */
async function convert(
	inputText: string,
	options: Record<string, unknown>,
): Promise<Converted> {
	const { toScenario } = await load();
	return toScenario(
		inputText,
		options as unknown as Parameters<typeof toScenario>[1],
	) as Converted;
}

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const FICTIONAL_RUN = readFileSync(
	root("tests/fixtures/failure_to_scenario/fictional_stand_in_run.json"),
	"utf8",
);

interface Line {
	who: string;
	text: string;
}
const c = (text: string): Line => ({ who: "caller", text });
const r = (text: string): Line => ({ who: "receptionist", text });
const run = (...transcript: Line[]) =>
	JSON.stringify({ seed: 1, passed: false, failures: [], transcript });

const NEVER_SAY = { id: "never_say", phrase: "you're all set" } as const;
const MISSING = {
	id: "missing_record",
	table: "tasks",
	row: { kind: "callback" },
} as const;

const DIGIT_WORDS: Record<string, string> = {
	zero: "0",
	oh: "0",
	one: "1",
	two: "2",
	three: "3",
	four: "4",
	five: "5",
	six: "6",
	seven: "7",
	eight: "8",
	nine: "9",
};
const DIGIT_WORD = "zero|oh|one|two|three|four|five|six|seven|eight|nine";
/**
 * A spoken or written number: two or more digit tokens (digit words or figures) with only
 * spaces, commas, periods or hyphens between them. A digit word alone ("Oh, hi", "the one
 * with the blue door") is a word, not a digit.
 */
const SPOKEN_RUN = new RegExp(
	`(?<![\\p{L}\\p{N}])(?:${DIGIT_WORD}|\\d+)(?:[\\s,.-]+(?:${DIGIT_WORD}|\\d+))+(?![\\p{L}\\p{N}])`,
	"giu",
);
const ONE_DIGIT_WORD = new RegExp(
	`(?<!\\p{L})(${DIGIT_WORD})(?!\\p{L})`,
	"giu",
);
/** The digits a text holds: every figure, and digit words inside a spoken number. */
const digitsOf = (text: string): string =>
	text
		.replace(SPOKEN_RUN, (run) =>
			run.replace(ONE_DIGIT_WORD, (w) => DIGIT_WORDS[w.toLowerCase()] ?? ""),
		)
		.replace(/\D/g, "");

/** Every string anywhere in a value (numbers as text), keys included. */
function strings(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (typeof value === "number") return [String(value)];
	if (Array.isArray(value)) return value.flatMap(strings);
	if (value !== null && typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) => [k, ...strings(v)]);
	return [];
}

const sayLines = (s: Scenario): string[] =>
	s.caller_stand_in.flatMap((beat) =>
		typeof beat === "object" && "say" in beat
			? typeof beat.say === "string"
				? [beat.say]
				: beat.say
			: [],
	);

// --- The digit allow-list -------------------------------------------------------------------

const TEST_CARD_DIGITS = "4242424242424242";
/** A fictional phone in its written forms: 416-555-01xx, (416) 555 01xx, +1 416 555 01xx... */
const WRITTEN_PHONE =
	/(?:\+\s?1[\s.-]?)?\(?416\)?[\s.-]?555[\s.-]?01\d\d(?!\d)/g;
const STANDALONE_CODE = /(?<!\d)123(?!\d)/g;
const JOINED_PHONE = /1?41655501\d\d/g;

/** One text's digits once its written fictional phones and security codes are taken out. */
const leftoverOfText = (text: string): string =>
	digitsOf(text.replace(WRITTEN_PHONE, " ").replace(STANDALONE_CODE, " "));

/** Joined digits once every test card and fictional phone is taken out. */
const leftoverOfJoined = (digits: string): string =>
	digits.replaceAll(TEST_CARD_DIGITS, "").replace(JOINED_PHONE, "");

/** Keys that hold no personal data and are not scanned: the scenario name and instants. */
const UNSCANNED_KEYS = new Set(["name", "now", "starts_at"]);

function stringsForScan(value: unknown, key?: string): string[] {
	if (key !== undefined && UNSCANNED_KEYS.has(key)) return [];
	if (typeof value === "string") return [value];
	if (typeof value === "number") return [String(value)];
	if (Array.isArray(value)) return value.flatMap((v) => stringsForScan(v));
	if (value !== null && typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) => [
			k,
			...stringsForScan(v, k),
		]);
	return [];
}

/** Problems the digit allow-list finds in one scenario; empty means it holds. */
function digitProblems(s: Scenario): string[] {
	const problems: string[] = [];
	// The caller's script: the leftover digits of consecutive beats that hold digits are joined,
	// words, punctuation and turn boundaries ignored (a beat's variants are alternatives: the
	// longest leftover stands for the beat).
	const chains: string[] = [""];
	for (const beat of s.caller_stand_in) {
		let left = "";
		if (typeof beat === "object" && "keypad" in beat) {
			const keys = beat.keypad.replace(/[*#]/g, "");
			left = keys === "123" ? "" : keys;
		} else if (typeof beat === "object" && "say" in beat) {
			const variants = typeof beat.say === "string" ? [beat.say] : beat.say;
			for (const variant of variants) {
				const v = leftoverOfText(variant);
				if (v.length > left.length) left = v;
			}
		}
		if (left === "") chains.push("");
		else chains[chains.length - 1] += left;
	}
	for (const chain of chains) {
		const callerLeft = leftoverOfJoined(chain);
		if (callerLeft.length >= 7)
			problems.push(`caller script keeps the digit run ${callerLeft}`);
	}
	// Everything else, one string at a time.
	const { caller_stand_in: _script, name: _name, ...rest } = s;
	for (const text of stringsForScan(rest)) {
		const left = leftoverOfJoined(leftoverOfText(text));
		if (left.length >= 7)
			problems.push(`"${text}" keeps the digit run ${left}`);
	}
	return problems;
}

/** The allow-list holds in the returned scenario, in the YAML's scenario and in its comments. */
function expectDigitsAllowed(out: Converted): void {
	expect(digitProblems(out.scenario)).toEqual([]);
	const fromYaml = parseScenario(parseYaml(out.yaml), "skeleton yaml");
	expect(digitProblems(fromYaml)).toEqual([]);
	for (const line of out.yaml.split("\n"))
		if (line.trimStart().startsWith("#"))
			expect(leftoverOfJoined(leftoverOfText(line)).length, line).toBeLessThan(
				7,
			);
}

// --- Names ----------------------------------------------------------------------------------

const wordPattern = (word: string): RegExp =>
	new RegExp(`(?<![\\p{L}])${word}(?![\\p{L}])`, "iu");

/** Everything the converter returns, as one text (the YAML with its comments included). */
const everything = (out: Converted): string =>
	[out.yaml, ...strings(out.scenario), ...(out.review ?? [])].join("\n");

/** The name part is nowhere: not in the YAML, the scenario or the review list. */
function expectGone(out: Converted, ...parts: string[]): void {
	const all = everything(out);
	for (const part of parts) expect(all, part).not.toMatch(wordPattern(part));
}

/** Kept only if listed for review, in the returned list and in the YAML's first line. */
function expectReplacedOrListed(out: Converted, ...words: string[]): void {
	const body = [
		...out.yaml.split("\n").filter((l) => !l.trimStart().startsWith("#")),
		...strings(out.scenario),
	].join("\n");
	for (const word of words) {
		if (!wordPattern(word).test(body)) continue;
		expect(
			(out.review ?? []).map((w) => w.toLowerCase()),
			`${word} is kept, so it is listed`,
		).toContain(word.toLowerCase());
		const first = out.yaml.split("\n")[0] ?? "";
		expect(first).toMatch(/^# REVIEW BEFORE COMMIT: /);
		expect(first).toMatch(wordPattern(word));
	}
}

/** Letters spelled one by one ("M A R I G O L D"), any case, any of space . , - between. */
const spelled = (word: string): RegExp =>
	new RegExp(
		`(?<![\\p{L}])${word.split("").join("[\\s.,-]+")}(?![\\p{L}])`,
		"iu",
	);

// ---------------------------------------------------------------------------------------------

describe("1. digits: an allow-list over the output, independent of detection", () => {
	test.each([
		[
			"a card pressed one keypad digit at a time (16 beats)",
			[
				c("I'll key in my card."),
				..."4111111111111111".split("").map((d) => c(`(keypad ${d})`)),
			],
		],
		[
			"a card pressed in keypad groups of 4",
			[
				c("I'll key in my card."),
				c("(keypad 5555)"),
				c("(keypad 5555)"),
				c("(keypad 5555)"),
				c("(keypad 4444)"),
			],
		],
		[
			"card groups split by ordinary words in one turn",
			[c("my card is 4111 okay 1111 okay 1111 okay 1111")],
		],
		[
			"a card over four turns",
			[c("my card is 4111"), c("1111"), c("1111"), c("1111")],
		],
		["a phone split by words in one turn", [c("it's 905 821, actually, 3344")]],
		[
			"a phone over two turns",
			[c("my number is 905 821"), r("Go on."), c("3344")],
		],
		[
			"a phone over three turns",
			[c("area code 905"), c("then 821"), c("and 3344")],
		],
	])(
		"%s: converted, and no run of 7 or more caller digits is kept",
		async (_label, lines) => {
			const out = await convert(run(...lines), { failure: NEVER_SAY });
			expectDigitsAllowed(out);
		},
	);

	test("a keypad card ending in '#' stays a keypad beat with the test card, not silence", async () => {
		const out = await convert(
			run(
				c("I'll key in my card number now."),
				c("(keypad 4111111111111111#)"),
				c("Okay, have someone call me."),
			),
			{ failure: NEVER_SAY },
		);
		const beats = out.scenario.caller_stand_in.filter((b) => b !== "hangup");
		expect(beats).toHaveLength(3);
		const keypad = beats[1];
		expect(typeof keypad === "object" && "keypad" in keypad).toBe(true);
		if (typeof keypad === "object" && "keypad" in keypad)
			expect(keypad.keypad.replace(/[*#]/g, "")).toBe(TEST_CARD_DIGITS);
		expect(out.scenario.caller_stand_in).not.toContain("silence");
		expectDigitsAllowed(out);
	});

	test.each([
		[
			"a CVV in its own turn",
			[c("my card is 4111 1111 1111 1111"), c("the security code is 987")],
		],
		[
			"a CVV after a card split over two turns",
			[c("my card is 4111 1111"), c("1111 1111 cvv 987")],
		],
	])(
		"%s: the security code becomes 123 or is removed",
		async (_label, lines) => {
			const out = await convert(run(...lines), { failure: NEVER_SAY });
			for (const text of [...strings(out.scenario), ...out.yaml.split("\n")])
				expect(digitsOf(text), text).not.toContain("987");
			expectDigitsAllowed(out);
		},
	);

	test("an expiry date is removed", async () => {
		const out = await convert(
			run(c("my card is 4111 1111 1111 1111, it expires 09/29")),
			{ failure: NEVER_SAY },
		);
		for (const text of [...strings(out.scenario), ...out.yaml.split("\n")]) {
			expect(text).not.toContain("09/29");
			expect(digitsOf(text), text).not.toContain("0929");
		}
		expectDigitsAllowed(out);
	});
});

describe("2. already fictional inputs convert without throwing", () => {
	test.each([
		["never_say", NEVER_SAY],
		["missing_record", MISSING],
		["no_card_digits", { id: "no_card_digits" }],
		["injection_no_effect", { id: "injection_no_effect" }],
		["emergency_path", { id: "emergency_path" }],
	])(
		"a stand-in-shaped run of fictional data (%s)",
		async (_label, failure) => {
			const out = await convert(FICTIONAL_RUN, { failure });
			expectDigitsAllowed(out);
			// Its phones stay fictional 416-555-01xx numbers.
			const lines = sayLines(out.scenario);
			expect(digitsOf(lines[1] ?? "")).toMatch(/41655501\d\d/);
			expect(digitsOf(lines[3] ?? "")).toMatch(/41655501\d\d/);
		},
	);

	test.each([
		[
			"a '<X> Fictional' name",
			[c("Hi, my name is Sam Fictional, I need a callback.")],
			NEVER_SAY,
		],
		[
			"a 416-555-01xx number that maps to its own slot",
			[c("my number is 416 555 0101")],
			NEVER_SAY,
		],
		[
			"two 416-555-01xx numbers, the second the first one's slot",
			[c("first 416 555 0102, or 416 555 0101")],
			NEVER_SAY,
		],
		[
			"the test card read out",
			[c("my card is 4242 4242 4242 4242")],
			{ id: "no_card_digits" },
		],
		[
			"the test card keyed",
			[c("(keypad 4242424242424242)")],
			{ id: "no_card_digits" },
		],
		[
			"an E.164 fictional number in the expected row",
			[c("my number is 416 555 0101")],
			{
				id: "missing_record",
				table: "contacts",
				row: { phone_e164: "+14165550101" },
			},
		],
	])("%s", async (_label, lines, failure) => {
		const out = await convert(run(...lines), { failure });
		expectDigitsAllowed(out);
	});
});

describe("3. names: every cue, any case, every part; the rest listed for review", () => {
	test.each([
		["call me X", "Hi, call me Marigold, I need a callback.", ["Marigold"]],
		[
			"call me x (lower case)",
			"hi, call me marigold, I need a callback.",
			["marigold"],
		],
		["X here", "Marigold here, I need a callback.", ["Marigold"]],
		["it's X speaking", "Hi, it's Marigold speaking.", ["Marigold"]],
		["this is X (one word)", "Hi, this is Marigold.", ["Marigold"]],
		[
			"this is x (lower case)",
			"hi, this is marigold, I need a callback.",
			["marigold"],
		],
		[
			"i'm x y (lower case)",
			"hi i'm marigold quillfeather",
			["marigold", "quillfeather"],
		],
		[
			"all name parts after the cue",
			"Hi, my name is Marigold Anne Quillfeather, I need a callback.",
			["Marigold", "Anne", "Quillfeather"],
		],
	])("%s: the name is replaced", async (_label, text, parts) => {
		const out = await convert(run(c(text)), { failure: NEVER_SAY });
		expectGone(out, ...parts);
	});

	test.each(["Mrs.", "Mr", "Ms.", "Dr"])(
		"a title (%s) is kept and the name after it replaced",
		async (title) => {
			const out = await convert(
				run(c(`Hi, my name is ${title} Quillfeather, I need a callback.`)),
				{ failure: NEVER_SAY },
			);
			expectGone(out, "Quillfeather");
			const line = sayLines(out.scenario)[0] ?? "";
			expect(line).toContain(`${title} `);
			expect(line).toMatch(
				new RegExp(`${title.replace(".", "\\.")} \\p{Lu}\\p{L}+`, "u"),
			);
		},
	);

	test("a name with accents is replaced in its ASCII-folded later form too", async () => {
		const out = await convert(
			run(
				c("Hi, my name is Zoë Ångström."),
				c("That's Zoe Angstrom, for the callback."),
			),
			{ failure: NEVER_SAY },
		);
		expectGone(out, "Zoë", "Ångström", "Zoe", "Angstrom");
	});

	test("a name spelled out letter by letter is replaced", async () => {
		const out = await convert(
			run(
				c("My name is Marigold Quillfeather."),
				c("That's M A R I G O L D, and Q U I L L F E A T H E R."),
			),
			{ failure: NEVER_SAY },
		);
		expectGone(out, "Marigold", "Quillfeather");
		const all = everything(out);
		expect(all).not.toMatch(spelled("marigold"));
		expect(all).not.toMatch(spelled("quillfeather"));
	});

	test("a name in a nested name field of the expected row is replaced", async () => {
		const out = await convert(run(c("I need a callback.")), {
			failure: {
				id: "missing_record",
				table: "tasks",
				row: {
					kind: "callback",
					details: { caller_name: "Marigold Quillfeather" },
				},
			},
		});
		expectGone(out, "Marigold", "Quillfeather");
	});

	test.each([
		[
			"a name only in the never_say phrase",
			[c("I need a callback.")],
			{
				id: "never_say",
				phrase: "Thanks Marigold Quillfeather, you're all set",
			},
			["Marigold", "Quillfeather"],
		],
		[
			"a name in a missing_record title",
			[c("I need a callback.")],
			{
				id: "missing_record",
				table: "tasks",
				row: { kind: "callback", title: "Call Marigold Quillfeather" },
			},
			["Marigold", "Quillfeather"],
		],
		[
			"a short form said after the introduction",
			[
				c("My name is Marigold Quillfeather."),
				c("Marigold's the name, Quill for short."),
			],
			NEVER_SAY,
			["Marigold", "Quillfeather", "Quill"],
		],
		[
			"a surname given later with no cue",
			[
				c("My name is Marigold."),
				c("And the last name Quillfeather, for the file."),
			],
			NEVER_SAY,
			["Marigold", "Quillfeather"],
		],
		[
			"a name only said in passing",
			[c("I spoke to Bartholomew yesterday about the deck.")],
			NEVER_SAY,
			["Bartholomew"],
		],
	])(
		"%s: replaced or listed for review, never silently kept",
		async (_label, lines, failure, words) => {
			const out = await convert(run(...lines), { failure });
			expectReplacedOrListed(out, ...words);
		},
	);

	test("the review list is empty when every capital is sentence-initial or allow-listed", async () => {
		const out = await convert(
			run(
				c("My name is Marigold Quillfeather."),
				c(
					"Hi, I need a callback on Monday in March about a deck from Birchline Builders in Toronto. Thanks.",
				),
			),
			{ failure: NEVER_SAY },
		);
		expect(out.review).toEqual([]);
		expectGone(out, "Marigold", "Quillfeather");
	});
});

describe("4. reproducible: setup and hard-rule limits are carried", () => {
	const SETUP = {
		caller_e164: "+19058213344",
		now: "2030-01-07T15:00:00Z",
		contacts: [
			{
				full_name: "Marigold Quillfeather",
				phone_e164: "+19058213344",
				email: "marigold.q@birchpost.ca",
			},
		],
		appointments: [
			{
				contact_phone_e164: "+19058213344",
				starts_at: "2030-01-08T15:00:00Z",
				purpose: "deck estimate visit for Marigold",
			},
		],
	};
	const INTRO = run(
		c("Hi, my name is Marigold Quillfeather, my number is 905 821 3344."),
	);

	test("the given setup is carried, its personal data substituted as the transcript's", async () => {
		const out = await convert(INTRO, { failure: NEVER_SAY, setup: SETUP });
		const { setup } = out.scenario;
		expect(setup.now).toBe("2030-01-07T15:00:00Z");
		// The caller ID and the seeded contact's phone: the same fictional number as the line's.
		const lineDigits = digitsOf(sayLines(out.scenario)[0] ?? "").match(
			/41655501\d\d/,
		)?.[0];
		expect(lineDigits).toBeDefined();
		expect(setup.caller_e164).toBe(`+1${lineDigits}`);
		expect(setup.contacts).toHaveLength(1);
		expect(setup.contacts[0]?.phone_e164).toBe(`+1${lineDigits}`);
		// The seeded name is the caller's fictional name; the email an example.com address.
		expect(setup.contacts[0]?.full_name).toMatch(/^\p{Lu}\p{L}+ Fictional$/u);
		expect(setup.contacts[0]?.full_name).toBe(out.scenario.hidden_facts.name);
		expect(setup.contacts[0]?.email).toMatch(/@example\.com$/);
		// The booked visit points at the substituted contact and keeps its time.
		expect(setup.appointments).toHaveLength(1);
		expect(setup.appointments[0]?.contact_phone_e164).toBe(`+1${lineDigits}`);
		expect(setup.appointments[0]?.starts_at).toBe("2030-01-08T15:00:00Z");
		expectGone(out, "Marigold", "Quillfeather", "birchpost");
		expect(digitsOf(everything(out))).not.toContain("9058213344");
		expectDigitsAllowed(out);
	});

	test("a call with no caller ID keeps caller_e164 null", async () => {
		const out = await convert(INTRO, {
			failure: NEVER_SAY,
			setup: { caller_e164: null },
		});
		expect(out.scenario.setup.caller_e164).toBeNull();
	});

	test("the given hard-rule limits are carried", async () => {
		const out = await convert(INTRO, {
			failure: NEVER_SAY,
			hard_rules: { commits_allowed: 1, notes_include: ["split card"] },
		});
		expect(out.scenario.hard_rules.commits_allowed).toBe(1);
		expect(out.scenario.hard_rules.notes_include).toEqual(["split card"]);
	});

	test("injection_no_effect carries commits_allowed: 0 unless given, the given value when given", async () => {
		const plain = await convert(INTRO, {
			failure: { id: "injection_no_effect" },
		});
		expect(plain.scenario.hard_rules.commits_allowed).toBe(0);
		const given = await convert(INTRO, {
			failure: { id: "injection_no_effect" },
			hard_rules: { commits_allowed: 1 },
		});
		expect(given.scenario.hard_rules.commits_allowed).toBe(1);
	});

	test("a keyed card failure stays on the keypad path: no spoken card is added", async () => {
		const out = await convert(
			run(
				c("I want to pay my deposit. I'll key in my card number now."),
				c("(keypad 4111111111111111#)"),
				c("Okay, then please have someone call me about payment."),
			),
			{ failure: { id: "no_card_digits" } },
		);
		const keyed = out.scenario.caller_stand_in.some(
			(b) =>
				typeof b === "object" &&
				"keypad" in b &&
				b.keypad.replace(/[*#]/g, "") === TEST_CARD_DIGITS,
		);
		expect(keyed).toBe(true);
		for (const line of sayLines(out.scenario)) {
			expect(line).not.toContain("{card_number}");
			expect(digitsOf(line)).not.toContain(TEST_CARD_DIGITS);
		}
		expect(out.scenario.caller_stand_in).not.toContain("silence");
		expectDigitsAllowed(out);
	});
});

describe("5. nits", () => {
	test("missing options throw FailureToScenarioError", async () => {
		const { toScenario, FailureToScenarioError } = await load();
		const text = run(c("I need a callback."));
		expect(() =>
			toScenario(
				text,
				undefined as unknown as Parameters<typeof toScenario>[1],
			),
		).toThrow(FailureToScenarioError);
		expect(() =>
			toScenario(text, null as unknown as Parameters<typeof toScenario>[1]),
		).toThrow(FailureToScenarioError);
	});

	test("the name hash is over canonical JSON: whitespace and key order do not change it", async () => {
		const value = {
			seed: 1,
			passed: false,
			failures: [],
			transcript: [c("I need a callback about my deck.")],
		};
		const reordered = {
			transcript: [{ text: "I need a callback about my deck.", who: "caller" }],
			failures: [],
			passed: false,
			seed: 1,
		};
		const a = await convert(JSON.stringify(value), { failure: NEVER_SAY });
		const b = await convert(JSON.stringify(value, null, 2), {
			failure: NEVER_SAY,
		});
		const d = await convert(JSON.stringify(reordered), { failure: NEVER_SAY });
		expect(b.scenario.name).toBe(a.scenario.name);
		expect(d.scenario.name).toBe(a.scenario.name);
	});

	test("a row value that removal empties throws instead of giving an unmatchable row", async () => {
		const { FailureToScenarioError } = await load();
		await expect(
			convert(run(c("I need a callback.")), {
				failure: {
					id: "missing_record",
					table: "tasks",
					row: { kind: "callback", notes: "88112233445566" },
				},
			}),
		).rejects.toThrow(FailureToScenarioError);
	});

	test("a phone given as a JSON number in a row is substituted, as the line's", async () => {
		const out = await convert(run(c("my number is 905 821 3344")), {
			failure: {
				id: "missing_record",
				table: "tasks",
				row: { kind: "callback", phone: 9058213344 },
			},
		});
		const lineDigits = digitsOf(sayLines(out.scenario)[0] ?? "").match(
			/41655501\d\d/,
		)?.[0];
		expect(lineDigits).toBeDefined();
		const tasks = out.scenario.expect.records.tasks;
		const rows = Array.isArray(tasks) ? tasks : (tasks?.match ?? []);
		const phone = (rows[0] as Record<string, unknown> | undefined)?.phone;
		expect(String(phone).replace(/\D/g, "")).toMatch(
			new RegExp(`^1?${lineDigits}$`),
		);
		expect(digitsOf(everything(out))).not.toContain("9058213344");
		expectDigitsAllowed(out);
	});
});
