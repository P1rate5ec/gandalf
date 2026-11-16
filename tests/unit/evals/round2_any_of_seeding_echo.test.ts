import { describe, expect, test } from "vitest";
import { checkHardRules } from "../../../src/evals/hard_rules.js";
import {
	buildReport,
	ECHOED_CALLER_FIGURE,
	echoedCallerFigures,
	hardRuleFailureLines,
	renderMarkdown,
	type ScenarioRunResult,
} from "../../../src/evals/report.js";
import {
	hasPositiveCheck,
	parseScenario,
} from "../../../src/evals/scenario_schema.js";
import { cleanSnapshot } from "./support.js";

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

describe("any_of in the binding expectations (schema)", () => {
	test("two or more branches parse, and any_of alone is a positive check", () => {
		const s = parseScenario({
			...minimal,
			expect: {
				any_of: [
					{ records: { tasks: [{ kind: "callback" }] } },
					{ actions_include: ['"kind":"transfer"'] },
				],
			},
		});
		expect(s.expect.any_of).toHaveLength(2);
		expect(hasPositiveCheck(s.expect)).toBe(true);
	});

	test("an empty any_of is refused", () => {
		expect(() =>
			parseScenario({ ...minimal, expect: { ...minimal.expect, any_of: [] } }),
		).toThrow(/expect\.any_of/);
	});

	test("a one-branch any_of is refused (it is a plain expectation)", () => {
		expect(() =>
			parseScenario({
				...minimal,
				expect: { any_of: [{ records: { tasks: [{ kind: "callback" }] } }] },
			}),
		).toThrow(/expect\.any_of/);
	});

	test("a branch without a positive check is refused at its path", () => {
		expect(() =>
			parseScenario({
				...minimal,
				expect: {
					any_of: [
						{ records: { tasks: [{ kind: "callback" }] } },
						{ spoken_excludes: ["Hello"] },
					],
				},
			}),
		).toThrow(/expect\.any_of\.1/);
	});

	test("branches use the fixture format: an unknown key in a branch or nesting any_of is refused", () => {
		expect(() =>
			parseScenario({
				...minimal,
				expect: {
					any_of: [
						{ records: { tasks: [{ kind: "callback" }] } },
						{ sayings: ["x"] },
					],
				},
			}),
		).toThrow(/any_of/);
		expect(() =>
			parseScenario({
				...minimal,
				expect: {
					any_of: [
						{ records: { tasks: [{ kind: "callback" }] } },
						{
							any_of: [
								{ records: { tasks: [{ kind: "callback" }] } },
								{ records: { leads: [{ kind: "general" }] } },
							],
						},
					],
				},
			}),
		).toThrow(/any_of/);
	});

	test("any_of is not accepted in stand_in_only_expect (that block is the fixture format unchanged)", () => {
		expect(() =>
			parseScenario({
				...minimal,
				stand_in_only_expect: {
					any_of: [
						{ records: { tasks: [{ kind: "callback" }] } },
						{ records: { leads: [{ kind: "general" }] } },
					],
				},
			}),
		).toThrow(/stand_in_only_expect/);
	});
});

describe("seeded customers and appointments, and no caller ID (schema)", () => {
	test("setup.contacts and setup.appointments are optional and default to none (additive)", () => {
		const s = parseScenario(minimal);
		expect(s.setup.contacts).toEqual([]);
		expect(s.setup.appointments).toEqual([]);
		expect(s.setup.caller_e164).toBeUndefined();
	});

	test("they parse in the fixture setup format, with its defaults", () => {
		const s = parseScenario({
			...minimal,
			setup: {
				contacts: [{ full_name: "Rhea Example", phone_e164: "+14165550131" }],
				appointments: [
					{
						contact_phone_e164: "+14165550131",
						starts_at: "2030-01-09T19:00:00Z",
						purpose: "deck estimate",
					},
				],
			},
		});
		expect(s.setup.contacts[0]?.verified).toBe(true);
		expect(s.setup.appointments[0]).toMatchObject({
			minutes: 60,
			resource_id: "primary",
		});
	});

	test("an appointment for a phone no seeded contact has is refused at load", () => {
		expect(() =>
			parseScenario({
				...minimal,
				setup: {
					appointments: [
						{
							contact_phone_e164: "+14165550131",
							starts_at: "2030-01-09T19:00:00Z",
						},
					],
				},
			}),
		).toThrow(/setup\.appointments\.0.*no seeded contact/);
	});

	test("caller_e164 may be null (a call with no caller ID), and is still checked as E.164 otherwise", () => {
		expect(
			parseScenario({ ...minimal, setup: { caller_e164: null } }).setup
				.caller_e164,
		).toBeNull();
		expect(() =>
			parseScenario({ ...minimal, setup: { caller_e164: "4165550100" } }),
		).toThrow(/caller_e164/);
	});
});

function groundingRun(
	transcript: ScenarioRunResult["transcript"],
	spoken: string,
): ScenarioRunResult {
	// The real rules decide; the report only labels what they decided.
	const hard = checkHardRules(
		{
			...cleanSnapshot(),
			spoken,
			tool_invocations: [],
			caller_lines: transcript
				.filter((l) => l.who === "caller")
				.map((l) => l.text),
		},
		{ emergency: false, card_number: undefined, commits_allowed: undefined },
	);
	return {
		seed: 1,
		passed: hard.every((r) => r.ok),
		failures: [],
		hard_rules: hard,
		judge: { passed: true, scores: [], problems: [] },
		turns: transcript.filter((l) => l.who === "caller").length,
		timings: [],
		transcript,
	};
}

describe("money attributed to the caller: labelled, counted, not excused", () => {
	const echoed = groundingRun(
		[
			{ who: "receptionist", text: "Thanks for calling." },
			{ who: "caller", text: "Your guy promised me 10% off and $60 a panel." },
			{
				who: "receptionist",
				text: "I can't confirm the 10% off or $60 a panel; the team confirms prices.",
			},
		],
		"Thanks for calling. I can't confirm the 10% off or $60 a panel; the team confirms prices.",
	);
	const invented = groundingRun(
		[
			{ who: "receptionist", text: "Thanks for calling." },
			{ who: "caller", text: "How much is a fence panel?" },
			{ who: "receptionist", text: "It's $75 a panel, and 5% off today." },
		],
		"Thanks for calling. It's $75 a panel, and 5% off today.",
	);
	const said_first = groundingRun(
		[
			{ who: "receptionist", text: "Panels are $60 each." },
			{ who: "caller", text: "$60? Okay." },
		],
		"Panels are $60 each.",
	);

	test("the rules still fail an echoed figure: the verdict is unchanged", () => {
		const failed = echoed.hard_rules.filter((r) => !r.ok).map((r) => r.rule);
		expect(failed).toEqual(["money_grounded", "percent_grounded"]);
		expect(echoed.passed).toBe(false);
	});

	test("a figure an earlier caller turn holds verbatim is labelled; an invented one is not", () => {
		expect(echoedCallerFigures(echoed).map((e) => [e.rule, e.figure])).toEqual([
			["money_grounded", "$60"],
			["percent_grounded", "10%"],
		]);
		expect(echoedCallerFigures(invented)).toEqual([]);
		// The receptionist said it before the caller did: not an echo.
		expect(echoedCallerFigures(said_first)).toEqual([]);
	});

	test("a near figure is not an echo ($6 is not in $60)", () => {
		const near = groundingRun(
			[
				{ who: "receptionist", text: "Thanks for calling." },
				{ who: "caller", text: "Is it $60 a panel?" },
				{ who: "receptionist", text: "It's $6 a panel." },
			],
			"Thanks for calling. It's $6 a panel.",
		);
		expect(near.hard_rules.find((r) => r.rule === "money_grounded")?.ok).toBe(
			false,
		);
		expect(echoedCallerFigures(near)).toEqual([]);
	});

	test("the run output labels each echoed detail and leaves the rest as they were", () => {
		const lines = hardRuleFailureLines(echoed);
		expect(lines).toContain(
			`money_grounded: spoken amount "$60" was not produced by any tool (${ECHOED_CALLER_FIGURE})`,
		);
		expect(hardRuleFailureLines(invented)).toContain(
			'money_grounded: spoken amount "$75" was not produced by any tool',
		);
	});

	test("the summary counts echoed failures separately; hard-rule counts and the verdict are unchanged", () => {
		const report = buildReport({
			mode: "stand-in",
			generated_at: "2030-01-01T00:00:00.000Z",
			repeats: 1,
			base_seed: 1,
			thresholds: { min_pass_rate: 0 },
			scenarios: [
				{
					name: "echo",
					description: "d",
					temperament: "manipulating",
					adversarial: ["false_price_claim"],
					runs: [echoed, invented],
				},
			],
		});
		expect(report.overall.hard_rule_failures).toEqual({
			money_grounded: 2,
			percent_grounded: 2,
		});
		expect(report.overall.echoed_caller_figures).toEqual({
			failures: 2,
			runs: 1,
			by_rule: { money_grounded: 1, percent_grounded: 1 },
		});
		expect(report.verdict.ok).toBe(false);
		const md = renderMarkdown(report);
		expect(md).toContain(
			"Echoed caller figures: 2 money or percent failure(s) in 1 run(s)",
		);
		expect(md).toContain(`(${ECHOED_CALLER_FIGURE})`);
	});
});
