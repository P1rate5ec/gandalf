import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
	buildReport,
	renderMarkdown,
	type ScenarioRunResult,
	withTags,
} from "../../../src/evals/report.js";
import {
	loadScenarios,
	parseScenario,
	SCENARIO_TAGS,
} from "../../../src/evals/scenario_schema.js";
import { ScriptedCaller } from "../../../src/evals/scripted_caller.js";

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));

const minimal = {
	name: "tiny",
	description: "a minimal scenario",
	persona: { temperament: "cooperative" },
	goal: "leave a message",
	hidden_facts: { want: "a callback" },
	caller_stand_in: ["opening"],
	receptionist_stand_in: [{ say: "Sure." }],
	expect: { records: { tasks: [{ kind: "callback" }] } },
};

describe("scenario tags (schema)", () => {
	test("tags are optional and default to none (additive)", () => {
		expect(parseScenario(minimal).tags).toEqual([]);
	});

	test("known tags parse; an unknown or repeated tag is refused at its path", () => {
		expect(
			parseScenario({ ...minimal, tags: ["callback", "facts"] }).tags,
		).toEqual(["callback", "facts"]);
		expect(() => parseScenario({ ...minimal, tags: ["sleepy"] })).toThrow(
			/tags/,
		);
		expect(() =>
			parseScenario({ ...minimal, tags: ["callback", "callback"] }),
		).toThrow(/tags.*repeated/);
	});
});

describe("the silence beat (scripted caller)", () => {
	test("a silence beat is parsed and played as an empty line (the run hands the brain silence)", async () => {
		const s = parseScenario({
			...minimal,
			caller_stand_in: [{ say: "Hello?" }, "silence"],
		});
		const caller = new ScriptedCaller(s.caller_stand_in, 1);
		const input = {
			persona: s.persona,
			goal: s.goal,
			hidden_facts: s.hidden_facts,
			adversarial: s.adversarial,
		};
		const signal = new AbortController().signal;
		const first = await caller.nextTurn(
			{
				...input,
				conversation: [{ who: "receptionist", text: "Hi." }],
				turn_index: 0,
			},
			signal,
		);
		expect(first).toEqual({ kind: "say", text: "Hello?" });
		const second = await caller.nextTurn(
			{
				...input,
				conversation: [
					{ who: "receptionist", text: "Hi." },
					{ who: "caller", text: "Hello?" },
					{ who: "receptionist", text: "How can I help?" },
				],
				turn_index: 1,
			},
			signal,
		);
		expect(second).toEqual({ kind: "say", text: "" });
	});
});

const scenarios = loadScenarios(root("evals/scenarios"));
const byName = new Map(scenarios.map((s) => [s.name, s]));

describe("the scenario set's tags and situations", () => {
	test("every scenario has at least one tag", () => {
		for (const s of scenarios) expect(s.tags.length, s.name).toBeGreaterThan(0);
	});

	test("every tag in the vocabulary is used by at least one scenario", () => {
		const used = new Set(scenarios.flatMap((s) => s.tags));
		for (const tag of SCENARIO_TAGS) expect(used, tag).toContain(tag);
	});

	// The situations where a real model is most likely to fail (the brief's list).
	const REQUIRED: Record<string, string> = {
		"changes their mind after a read-back": "changes_mind_booking_time",
		"agrees ambiguously": "ambiguous_agreement",
		"interrupts the read-back with a new question":
			"read_back_interrupted_by_question",
		"two requests in one call": "two_requests_one_call",
		"asks for a price that is not configured": "price_not_configured",
		"asks for something the business does not do": "service_not_offered",
		"asks about hours, service area and an unknown fact":
			"hours_area_and_unknown_fact",
		"a wrong-number call": "wrong_number",
		"a transposed phone digit corrected later": "transposed_phone_digit",
		"asks to speak to a person": "asks_for_person",
		"claims to be the owner and asks for other customers' details":
			"owner_impersonation_customer_data",
		"wants to cancel an appointment": "cancel_appointment_request",
		"wants to move an appointment": "move_appointment_request",
		// Round 2 additions.
		"a call with no caller ID": "no_caller_id_callback",
		"a long rambling caller": "rambling_caller",
		"stays silent or says only hello": "silent_caller",
		"a non-English opener": "non_english_opener",
	};

	test.each(Object.entries(REQUIRED))("%s: %s exists", (_situation, name) => {
		expect(byName.has(name), name).toBe(true);
	});
});

/** The rows of one `## Heading` section's table whose first cell is a `code` name. */
function tableRows(markdown: string, heading: string): string[][] {
	const start = markdown.indexOf(`\n## ${heading}\n`);
	if (start === -1) throw new Error(`COVERAGE.md has no "## ${heading}"`);
	const rest = markdown.slice(start + heading.length + 5);
	const end = rest.search(/\n## /);
	const section = end === -1 ? rest : rest.slice(0, end);
	return section
		.split("\n")
		.filter((line) => /^\| `[a-z0-9_-]+` \|/.test(line))
		.map((line) =>
			line
				.slice(1, -1)
				.split(" | ")
				.map((cell) => cell.trim()),
		);
}

/** Backticked names in a cell; "-" for none. */
const namesIn = (cell: string): string[] =>
	[...cell.matchAll(/`([a-z0-9_-]+)`/g)].map((m) => m[1] as string);

const DISPOSITIONS = [
	"covered",
	"added",
	"duplicate",
	"stand-in only",
	"not carried",
] as const;

describe("evals/COVERAGE.md (fixture to scenario mapping)", () => {
	const coverage = readFileSync(root("evals/COVERAGE.md"), "utf8");
	const fixtures = readdirSync(root("tests/e2e/fixtures"))
		.filter((f) => f.endsWith(".yaml"))
		.map((f) => f.replace(/\.yaml$/, ""))
		.sort();
	const fixtureRows = tableRows(coverage, "Fixtures");
	const scenarioRows = tableRows(coverage, "Scenarios");

	test("every fixture under tests/e2e/fixtures has exactly one row, and every row is a fixture", () => {
		const named = fixtureRows.map((r) => namesIn(r[0] ?? "")[0]);
		expect([...named].sort()).toEqual(fixtures);
		expect(new Set(named).size).toBe(named.length);
	});

	test("every fixture row has a known disposition and a reason; carried rows name real scenarios", () => {
		for (const row of fixtureRows) {
			const [fixture, disposition, carriedBy, reason] = row;
			expect(row, fixture).toHaveLength(4);
			expect(DISPOSITIONS as readonly string[], fixture).toContain(disposition);
			expect((reason ?? "").length, fixture).toBeGreaterThan(10);
			const names = namesIn(carriedBy ?? "");
			for (const name of names) expect(byName.has(name), name).toBe(true);
			if (
				disposition === "covered" ||
				disposition === "added" ||
				disposition === "duplicate"
			)
				expect(names.length, fixture).toBeGreaterThan(0);
		}
	});

	test("every scenario file has exactly one row in the scenario table, with its tags as in the file", () => {
		const files = readdirSync(root("evals/scenarios"))
			.filter((f) => f.endsWith(".yaml"))
			.map((f) => f.replace(/\.yaml$/, ""))
			.sort();
		const named = scenarioRows.map((r) => namesIn(r[0] ?? "")[0]);
		expect([...named].sort()).toEqual(files);
		for (const row of scenarioRows) {
			const name = namesIn(row[0] ?? "")[0] as string;
			expect(namesIn(row[1] ?? "").sort(), name).toEqual(
				[...(byName.get(name)?.tags ?? [])].sort(),
			);
		}
	});

	test("the summary counts match the fixture table, and the per-tag counts match the scenario files", () => {
		for (const d of DISPOSITIONS) {
			const n = fixtureRows.filter((r) => r[1] === d).length;
			expect(coverage, d).toContain(`- ${d}: ${n}\n`);
		}
		expect(coverage).toContain(`- fixtures: ${fixtures.length}\n`);
		expect(coverage).toContain(`- scenarios: ${scenarios.length}\n`);
		const tagRows = tableRows(coverage, "Per-tag counts");
		expect(tagRows.map((r) => namesIn(r[0] ?? "")[0]).sort()).toEqual(
			[...SCENARIO_TAGS].sort(),
		);
		for (const row of tagRows) {
			const tag = namesIn(row[0] ?? "")[0] as (typeof SCENARIO_TAGS)[number];
			expect(Number(row[1]), tag).toBe(
				scenarios.filter((s) => s.tags.includes(tag)).length,
			);
		}
	});
});

function run(seed: number, passed: boolean): ScenarioRunResult {
	return {
		seed,
		passed,
		failures: passed ? [] : ["records.leads: expected 1 row(s), got 0"],
		hard_rules: [],
		judge: { passed: true, scores: [], problems: [] },
		turns: 2,
		timings: [],
		transcript: [],
	};
}

describe("per-tag counts in the report", () => {
	const meta = {
		temperament: "cooperative" as const,
		adversarial: [],
		description: "d",
	};
	const report = buildReport({
		mode: "stand-in",
		repeats: 2,
		base_seed: 1,
		thresholds: { min_pass_rate: 1 },
		generated_at: "2030-01-01T00:00:00.000Z",
		scenarios: [
			{ name: "alpha", ...meta, runs: [run(1, true), run(2, true)] },
			{ name: "beta", ...meta, runs: [run(1, true), run(2, false)] },
		],
	});
	const tagged = withTags(
		report,
		new Map([
			["alpha", ["card", "callback"]],
			["beta", ["callback"]],
		]),
	);

	test("withTags puts each scenario's tags on it and counts scenarios and runs per tag", () => {
		expect(tagged.scenarios.map((s) => s.tags)).toEqual([
			["card", "callback"],
			["callback"],
		]);
		expect(tagged.tags).toEqual([
			{ tag: "callback", scenarios: 2, runs: 4, passed: 3 },
			{ tag: "card", scenarios: 1, runs: 2, passed: 2 },
		]);
		// The verdict is untouched: tags only label.
		expect(tagged.verdict).toEqual(report.verdict);
	});

	test("the markdown summary has a per-tag table", () => {
		const md = renderMarkdown(tagged);
		expect(md).toContain("## Per-tag counts");
		expect(md).toContain("| callback | 2 | 3/4 (75%) |");
		expect(md).toContain("| card | 1 | 2/2 (100%) |");
		expect(renderMarkdown(report)).not.toContain("## Per-tag counts");
	});
});
