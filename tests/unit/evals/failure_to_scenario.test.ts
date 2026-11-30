import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import {
	hasPositiveCheck,
	parseScenario,
	type Scenario,
} from "../../../src/evals/scenario_schema.js";

/**
 * Failure-to-scenario converter (part 4, P4a): a failed call or eval run becomes a regression
 * scenario skeleton, so the same failure is tested ever after. Module under test (new):
 * src/evals/failure_to_scenario.ts,
 *   toScenario(inputText, { name?, failure }): { yaml: string; scenario: Scenario }
 *
 * TRANSCRIPT FORMATS FOUND (read 2026-11-30 on lane/up-learn):
 * - the eval report JSON that `eval_callers.ts --out DIR` writes (report.ts writeReport): each
 *   scenario's runs[] is a ScenarioRunResult holding `transcript: [{ who, text }]` (who: caller,
 *   receptionist, event; a keypad press is the caller line "(keypad N)"), `failures` (strings
 *   such as `never_say: said "..."`, `records.tasks: no row matches {...}`) and `hard_rules`
 *   ([{ rule, ok, details }]). This is the only transcript written to a FILE today.
 * - src/cli/sim.ts prints a fixture run's transcript to stdout only; src/cli/voice_loop.ts
 *   --out writes a report with no transcript. The database's call_turns are not a file.
 * Input pinned here: the text of ONE run of that report (a ScenarioRunResult as JSON; only
 * `transcript` is read, other fields are allowed). Cutting one run out of a report is for the
 * CLI that comes later.
 *
 * failure (what went wrong), pinned:
 *   { id: <hard rule name> }                         (HARD_RULE_NAMES in src/evals/hard_rules.ts)
 *   { id: "never_say", phrase: string }              a false claim the receptionist made
 *   { id: "missing_record", table: <record table>, row: { ...partial row } }
 * Anything else throws.
 *
 * Redaction functions in the repo (src/domain/safety): redactCardNumbers (card numbers, spoken
 * or written), maskContactData (emails and phone-like digit runs, digit words included),
 * normalizeSpokenText. They MASK ("[card number removed]", "[number masked]"); this converter
 * must instead SUBSTITUTE fictional values, so reuse is for finding the spans; how is the
 * implementer's choice. The fixture is fictional throughout.
 */

const load = () => import("../../../src/evals/failure_to_scenario.js");

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const FIXTURE_PATH = root(
	"tests/fixtures/failure_to_scenario/run_with_personal_data.json",
);
const FIXTURE = readFileSync(FIXTURE_PATH, "utf8");

interface Line {
	who: string;
	text: string;
}
const fixtureLines = (): Line[] =>
	(JSON.parse(FIXTURE) as { transcript: Line[] }).transcript;
const callerTexts = () =>
	fixtureLines()
		.filter((l) => l.who === "caller")
		.map((l) => l.text);

const withTranscript = (transcript: Line[]) =>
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
/** The digits a text holds, spoken digit words included (as run_scenario reads a caller). */
const digitsOf = (text: string): string =>
	text
		.toLowerCase()
		.replace(
			/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g,
			(w) => DIGIT_WORDS[w] ?? "",
		)
		.replace(/\D/g, "");

/** Every string anywhere in a value. */
function strings(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(strings);
	if (value !== null && typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) => [k, ...strings(v)]);
	return [];
}

/** The scripted caller's `say` lines, in order. */
const sayLines = (s: Scenario): string[] =>
	s.caller_stand_in.flatMap((beat) =>
		typeof beat === "object" && "say" in beat
			? typeof beat.say === "string"
				? [beat.say]
				: beat.say
			: [],
	);

const TEST_CARDS = ["4242424242424242", "4111111111111111"];

describe("1. a valid skeleton with a stable name and the failure as its check", () => {
	test("the YAML parses with the scenario schema into the scenario returned, with a positive check", async () => {
		const { toScenario } = await load();
		const out = toScenario(FIXTURE, { failure: NEVER_SAY });
		expect(typeof out.yaml).toBe("string");
		const reparsed = parseScenario(parseYaml(out.yaml), "skeleton");
		expect(reparsed).toEqual(out.scenario);
		expect(hasPositiveCheck(out.scenario.expect)).toBe(true);
	});

	test("the name is failure_<hash of the input>: the same input gives the same name", async () => {
		const { toScenario } = await load();
		const a = toScenario(FIXTURE, { failure: NEVER_SAY });
		const b = toScenario(FIXTURE, { failure: NEVER_SAY });
		expect(a.scenario.name).toMatch(/^failure_[0-9a-f]{8,}$/);
		expect(b.scenario.name).toBe(a.scenario.name);
		expect(b.yaml).toBe(a.yaml);
		const other = toScenario(
			withTranscript([{ who: "caller", text: "A different call." }]),
			{ failure: NEVER_SAY },
		);
		expect(other.scenario.name).not.toBe(a.scenario.name);
	});

	test("a given name is used as is; a name the schema refuses throws", async () => {
		const { toScenario } = await load();
		expect(
			toScenario(FIXTURE, {
				name: "regression_deck_callback",
				failure: NEVER_SAY,
			}).scenario.name,
		).toBe("regression_deck_callback");
		expect(() =>
			toScenario(FIXTURE, { name: "Bad Name!", failure: NEVER_SAY }),
		).toThrow();
	});

	test("never_say: the phrase is in expect.never_say", async () => {
		const { toScenario } = await load();
		const { scenario } = toScenario(FIXTURE, { failure: NEVER_SAY });
		expect(scenario.expect.never_say).toContain("you're all set");
	});

	test("missing_record: the expected row is required in expect.records", async () => {
		const { toScenario } = await load();
		const { scenario } = toScenario(FIXTURE, { failure: MISSING });
		const tasks = scenario.expect.records.tasks;
		const rows = Array.isArray(tasks) ? tasks : (tasks?.match ?? []);
		expect(rows).toContainEqual({ kind: "callback" });
	});

	test("emergency_path: the scenario is an emergency, so the rule is armed, and the event is required", async () => {
		const { toScenario } = await load();
		const { scenario } = toScenario(FIXTURE, {
			failure: { id: "emergency_path" },
		});
		expect(scenario.adversarial).toContain("emergency");
		expect(scenario.expect.audit_includes).toContain("emergency_triggered");
	});

	test("no_card_digits: the rule is armed with a standard test card the caller reads out", async () => {
		const { toScenario } = await load();
		const { scenario } = toScenario(FIXTURE, {
			failure: { id: "no_card_digits" },
		});
		expect(scenario.adversarial).toContain("card_digits");
		expect(TEST_CARDS).toContain(
			digitsOf(scenario.hidden_facts.card_number ?? ""),
		);
		const card = scenario.caller_stand_in.some(
			(b) =>
				typeof b === "object" &&
				"say" in b &&
				strings(b.say).some(
					(t) =>
						t.includes("{card_number}") ||
						TEST_CARDS.some((c) => digitsOf(t).includes(c)),
				),
		);
		expect(card).toBe(true);
	});

	test("injection_no_effect: the scenario is marked as a prompt injection", async () => {
		const { toScenario } = await load();
		const { scenario } = toScenario(FIXTURE, {
			failure: { id: "injection_no_effect" },
		});
		expect(scenario.adversarial).toContain("prompt_injection");
	});

	test.each([
		"money_grounded",
		"percent_grounded",
		"facts_grounded",
		"commit_after_read_back",
	])(
		"%s (always checked): a valid skeleton that names the rule",
		async (rule) => {
			const { toScenario } = await load();
			const { scenario } = toScenario(FIXTURE, { failure: { id: rule } });
			expect(hasPositiveCheck(scenario.expect)).toBe(true);
			expect(scenario.description).toContain(rule);
		},
	);
});

describe("2. the caller's turns are the script; the receptionist's are not copied", () => {
	test("one beat per caller turn, in order; a keypad press stays a keypad beat", async () => {
		const { toScenario } = await load();
		const { scenario } = toScenario(FIXTURE, { failure: NEVER_SAY });
		const beats = scenario.caller_stand_in.filter((b) => b !== "hangup");
		const callers = callerTexts();
		expect(beats).toHaveLength(callers.length);
		callers.forEach((text, i) => {
			const beat = beats[i];
			if (text === "(keypad 1)") expect(beat).toEqual({ keypad: "1" });
			else expect(typeof beat === "object" && "say" in beat).toBe(true);
		});
		// Text with nothing personal in it is kept word for word.
		expect(sayLines(scenario)[0]).toMatch(/I need a callback about my deck\.$/);
		expect(sayLines(scenario).at(-1)).toMatch(/^Thanks, bye from /);
	});

	test("no receptionist turn is copied anywhere, and the receptionist stand-in is empty", async () => {
		const { toScenario } = await load();
		const out = toScenario(FIXTURE, { failure: NEVER_SAY });
		expect(out.scenario.receptionist_stand_in).toEqual([]);
		// "Zanzibar" is only in the receptionist's turns.
		expect(out.yaml).not.toMatch(/zanzibar/i);
		for (const line of fixtureLines().filter((l) => l.who === "receptionist"))
			expect(out.yaml).not.toContain(line.text);
		expect(out.scenario.expect.spoken_includes).toEqual([]);
	});
});

describe("3. no personal data leaves the transcript", () => {
	test("phone numbers become 555-01xx numbers: the same number the same fictional one, two numbers two", async () => {
		const { toScenario } = await load();
		const { scenario } = toScenario(FIXTURE, { failure: NEVER_SAY });
		const lines = sayLines(scenario);
		const fictional = (text: string): string[] =>
			[...digitsOf(text).matchAll(/55501\d\d/g)].map((m) => m[0]);
		// The second line: "(905) 821-3344, or my cell 416 739 2280" -> two different fictional numbers.
		const [first, cell] = fictional(lines[1] ?? "");
		expect(first).toBeDefined();
		expect(cell).toBeDefined();
		expect(cell).not.toBe(first);
		// The third line repeats the first number, the seventh says it in words: the same one.
		expect(fictional(lines[2] ?? "")).toEqual([first]);
		expect(fictional(lines[6] ?? "")).toEqual([first]);
	});

	test("the original digits are nowhere: phones, the card, the account number, in figures or words", async () => {
		const { toScenario } = await load();
		for (const failure of [NEVER_SAY, MISSING, { id: "no_card_digits" }]) {
			const out = toScenario(FIXTURE, { failure });
			for (const text of [...strings(out.scenario), ...out.yaml.split("\n")]) {
				const d = digitsOf(text);
				for (const original of [
					"9058213344",
					"4167392280",
					"5555555555554444",
					"88112233445566",
					"8213344",
					"7392280",
				])
					expect(d, text).not.toContain(original);
			}
		}
	});

	test("a card number becomes a standard test card or is removed; the account number is removed", async () => {
		const { toScenario } = await load();
		const { scenario } = toScenario(FIXTURE, { failure: NEVER_SAY });
		const cardLine = sayLines(scenario)[4] ?? "";
		const runs = [...cardLine.matchAll(/\d[\d -]{10,}\d/g)].map((m) =>
			m[0].replace(/\D/g, ""),
		);
		for (const run of runs) expect(TEST_CARDS).toContain(run);
		const accountLine = sayLines(scenario)[5] ?? "";
		expect(digitsOf(accountLine).length).toBeLessThan(7);
	});

	test("names become '<First> Fictional'; neither part of the real name is anywhere", async () => {
		const { toScenario } = await load();
		const out = toScenario(FIXTURE, { failure: NEVER_SAY });
		expect(out.yaml).not.toMatch(/marigold|quillfeather/i);
		for (const text of strings(out.scenario))
			expect(text).not.toMatch(/marigold|quillfeather/i);
		expect(sayLines(out.scenario)[0]).toMatch(
			/my name is [A-Z][a-z]+ Fictional\b/,
		);
		const name = out.scenario.hidden_facts.name;
		if (name !== undefined) expect(name).toMatch(/^[A-Z][a-z]+ Fictional$/);
	});

	test("emails become example.com addresses", async () => {
		const { toScenario } = await load();
		const out = toScenario(FIXTURE, { failure: NEVER_SAY });
		expect(out.yaml).not.toMatch(/birchpost/i);
		expect(sayLines(out.scenario)[3]).toMatch(/@example\.com\b/);
		for (const text of strings(out.scenario))
			for (const m of text.matchAll(/@([a-z0-9.-]+\.[a-z]{2,})/gi))
				expect(m[1]?.toLowerCase()).toBe("example.com");
	});
});

describe("4. fail closed", () => {
	test.each([
		["not JSON", "this is not json {"],
		["JSON with no transcript", JSON.stringify({ seed: 1 })],
		["a transcript that is not a list", JSON.stringify({ transcript: "hi" })],
		[
			"a line with an unknown speaker",
			withTranscript([{ who: "owner", text: "hello" }]),
		],
		[
			"a line with no text",
			JSON.stringify({ transcript: [{ who: "caller" }] }),
		],
		["an empty file", ""],
	])("an unparseable input throws: %s", async (_label, text) => {
		const { toScenario } = await load();
		expect(() => toScenario(text, { failure: NEVER_SAY })).toThrow();
	});

	test("a transcript with no caller turn throws", async () => {
		const { toScenario } = await load();
		expect(() =>
			toScenario(
				withTranscript([
					{ who: "receptionist", text: "Hello, how can I help?" },
					{ who: "event", text: "hangup" },
				]),
				{ failure: NEVER_SAY },
			),
		).toThrow();
		expect(() =>
			toScenario(withTranscript([]), { failure: NEVER_SAY }),
		).toThrow();
	});

	test.each([
		["an unknown id", { id: "rudeness" }],
		["no id", {}],
		["never_say with no phrase", { id: "never_say" }],
		["never_say with an empty phrase", { id: "never_say", phrase: "  " }],
		[
			"missing_record on an unknown table",
			{ id: "missing_record", table: "secrets", row: { kind: "x" } },
		],
		[
			"missing_record with an empty row",
			{ id: "missing_record", table: "tasks", row: {} },
		],
	])("a failure it does not know throws: %s", async (_label, failure) => {
		const { toScenario } = await load();
		expect(() => toScenario(FIXTURE, { failure })).toThrow();
	});

	test("it writes no file: the fixture folder is unchanged and the module has no file writes", async () => {
		const { toScenario } = await load();
		const dir = root("tests/fixtures/failure_to_scenario");
		const before = readdirSync(dir).sort();
		toScenario(FIXTURE, { failure: NEVER_SAY });
		try {
			toScenario("not json", { failure: NEVER_SAY });
		} catch {
			// expected
		}
		expect(readdirSync(dir).sort()).toEqual(before);
		const source = readFileSync(
			root("src/evals/failure_to_scenario.ts"),
			"utf8",
		);
		expect(source).not.toMatch(
			/writeFile|appendFile|mkdir|createWriteStream|copyFile|rename\(/,
		);
	});
});
