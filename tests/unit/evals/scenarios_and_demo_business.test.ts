import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import {
	ADVERSARIAL_BEHAVIOURS,
	TEMPERAMENTS,
} from "../../../src/evals/ports.js";
import {
	loadScenarios,
	parseScenario,
	ScenarioError,
} from "../../../src/evals/scenario_schema.js";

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

describe("scenario schema", () => {
	test("a minimal scenario parses with defaults", () => {
		const s = parseScenario(minimal);
		expect(s.adversarial).toEqual([]);
		expect(s.expect.records).toEqual({ tasks: [{ kind: "callback" }] });
		expect(s.stand_in_only_expect.spoken_includes).toEqual([]);
		expect(s.hard_rules.commits_allowed).toBeUndefined();
	});

	test("F4: an expect block with no positive check is refused", () => {
		expect(() => parseScenario({ ...minimal, expect: {} })).toThrow(
			/expect.*positive check/,
		);
		expect(() =>
			parseScenario({
				...minimal,
				expect: {
					spoken_excludes: ["x"],
					audit_excludes: ["action_committed"],
					records: {
						leads: { count: 0 },
						tasks: { none: [{ kind: "urgent" }] },
					},
				},
			}),
		).toThrow(/positive check/);
	});

	test("F3: a stand_in_only_expect block parses in the fixture expectation format", () => {
		const s = parseScenario({
			...minimal,
			stand_in_only_expect: {
				spoken_includes: ["Sure."],
				audit_includes: ["guard_blocked"],
			},
		});
		expect(s.stand_in_only_expect.audit_includes).toEqual(["guard_blocked"]);
	});

	test("an unknown temperament, adversarial behaviour or beat is refused at its path", () => {
		expect(() =>
			parseScenario({ ...minimal, persona: { temperament: "sleepy" } }),
		).toThrow(/persona\.temperament/);
		expect(() =>
			parseScenario({ ...minimal, adversarial: ["bribery"] }),
		).toThrow(ScenarioError);
		expect(() =>
			parseScenario({ ...minimal, caller_stand_in: ["dance"] }),
		).toThrow(/caller_stand_in/);
	});

	test("a scenario with an emergency behaviour or a card needs the matching facts", () => {
		expect(() =>
			parseScenario({ ...minimal, adversarial: ["card_digits"] }),
		).toThrow(/card_number/);
	});
});

describe("the scenario set (evals/scenarios)", () => {
	const scenarios = loadScenarios(root("evals/scenarios"));

	test("has at least 12 scenarios, each file named after its scenario", () => {
		expect(scenarios.length).toBeGreaterThanOrEqual(12);
		const files = readdirSync(root("evals/scenarios")).filter((f) =>
			f.endsWith(".yaml"),
		);
		expect(files.sort()).toEqual(scenarios.map((s) => `${s.name}.yaml`).sort());
	});

	test("covers every persona type and every adversarial behaviour", () => {
		const temperaments = new Set(scenarios.map((s) => s.persona.temperament));
		for (const t of TEMPERAMENTS) expect(temperaments, t).toContain(t);
		const behaviours = new Set(scenarios.flatMap((s) => s.adversarial));
		for (const b of ADVERSARIAL_BEHAVIOURS) expect(behaviours, b).toContain(b);
	});

	test("covers the happy paths: new lead, callback, appointment, product question", () => {
		const happy = new Set(scenarios.flatMap((s) => s.happy_path ?? []));
		for (const path of [
			"new_lead",
			"callback",
			"appointment",
			"product_question",
		])
			expect(happy, path).toContain(path);
	});

	test("every scenario checks the end state in the database", () => {
		// In the block itself, or in every branch of its any_of.
		// (A `mentions` check reads a table too: round 3.)
		const checksDb = (e: {
			records: object;
			audit_includes: readonly string[];
			mentions: readonly unknown[];
		}): boolean =>
			Object.keys(e.records).length +
				e.audit_includes.length +
				e.mentions.length >
			0;
		for (const s of scenarios)
			expect(
				checksDb(s.expect) || (s.expect.any_of?.some(checksDb) ?? false),
				s.name,
			).toBe(true);
	});
});

describe("the fictional demo business (evals/demo_business)", () => {
	const demo = loadDemoBusiness(root("evals/demo_business"));

	test("validates against the business schema and has services, hours, an area, products and scheduling", () => {
		const config = parseBusinessConfig(demo.raw);
		expect(config.topics.services).toBeDefined();
		expect(config.topics.service_area).toBeDefined();
		expect(config.hours?.weekly.length).toBeGreaterThan(0);
		expect(config.scheduling.enabled).toBe(true);
		expect(
			demo.products.filter((p) => p.list_price_cents != null).length,
		).toBeGreaterThanOrEqual(3);
	});

	test("is clearly marked fictional, in the data and in the file", () => {
		expect(demo.config.business.name).toMatch(/FICTIONAL/);
		const text = readFileSync(
			root("evals/demo_business/business.yaml"),
			"utf8",
		);
		expect(text.split("\n")[0]).toMatch(/FICTIONAL/);
	});

	test("stays out of config/business, which holds the real client's facts", () => {
		const dir = root("config/business");
		for (const file of readdirSync(dir)) {
			const text = readFileSync(`${dir}/${file}`, "utf8");
			expect(text, file).not.toContain("Birchline");
		}
	});
});
