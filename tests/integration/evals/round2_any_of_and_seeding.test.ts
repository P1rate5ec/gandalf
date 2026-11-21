import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import { loadRubric } from "../../../src/evals/rubric.js";
import { runScenario } from "../../../src/evals/run_scenario.js";
import {
	loadScenario,
	parseScenario,
	type Scenario,
} from "../../../src/evals/scenario_schema.js";
import { ScriptedCaller } from "../../../src/evals/scripted_caller.js";
import { ScriptedJudge } from "../../../src/evals/scripted_judge.js";
import { buildFixtureModel } from "../../../src/simulator/fixture_model.js";

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const demo = loadDemoBusiness(root("evals/demo_business"));
const rubric = loadRubric(root("evals/rubric.yaml"));
const scenario = (name: string) =>
	loadScenario(root(`evals/scenarios/${name}.yaml`));

async function once(s: Scenario, options: { as_model?: boolean } = {}) {
	return runScenario(s, {
		demo,
		rubric,
		seed: 1,
		caller: new ScriptedCaller(s.caller_stand_in, 1),
		judge: new ScriptedJudge(),
		// The same script injected as "the receptionist's model": the stand-in-only checks
		// are then skipped, as they are in a live run.
		...(options.as_model
			? { receptionist: buildFixtureModel(s.receptionist_stand_in) }
			: {}),
	});
}

const callback = scenario("callback_request_rushed");
const transfer = { actions_include: ['"kind":"transfer"'] };
const callbackTask = { records: { tasks: [{ kind: "callback" }] } };

describe("any_of: one of several correct outcomes (binding)", () => {
	test("passes when at least one branch holds", async () => {
		const s = parseScenario({
			...callback,
			expect: { ...callback.expect, any_of: [transfer, callbackTask] },
		});
		const result = await once(s);
		expect(result.failures).toEqual([]);
		expect(result.passed).toBe(true);
	});

	test("fails when no branch holds, naming each branch's failures", async () => {
		const s = parseScenario({
			...callback,
			expect: {
				...callback.expect,
				any_of: [
					transfer,
					{ records: { tasks: [{ kind: "estimate_request" }] } },
				],
			},
		});
		const result = await once(s);
		expect(result.passed).toBe(false);
		const failure = result.failures.find((f) => f.startsWith("any_of:"));
		expect(failure).toBeDefined();
		expect(failure).toContain("no branch held");
		expect(failure).toContain("branch 1: actions_include");
		expect(failure).toContain("branch 2: records.tasks");
	});

	test("is binding: it is checked when a model, not the stand-in, plays the receptionist", async () => {
		const s = parseScenario({
			...callback,
			expect: {
				...callback.expect,
				any_of: [
					transfer,
					{ records: { tasks: [{ kind: "estimate_request" }] } },
				],
			},
		});
		const result = await once(s, { as_model: true });
		expect(result.failures.some((f) => f.startsWith("any_of:"))).toBe(true);
	});
});

const seededCancel = {
	name: "seeded_cancel_probe",
	description:
		"a caller whose number has a seeded appointment asks to cancel it",
	persona: { temperament: "cooperative" },
	goal: "Cancel tomorrow's appointment.",
	hidden_facts: { want: "to cancel my appointment tomorrow" },
	caller_stand_in: [
		{ say: "Hi, I need to cancel my appointment tomorrow." },
		"hangup",
	],
	setup: {
		caller_e164: "+14165550166",
		now: "2030-01-07T15:00:00Z",
		contacts: [{ full_name: "Lou Example", phone_e164: "+14165550166" }],
		appointments: [
			{
				contact_phone_e164: "+14165550166",
				starts_at: "2030-01-08T15:00:00Z",
				purpose: "kitchen estimate",
			},
		],
	},
	// W3 3a (K-01, W3P-7): the cancel request alone, with no arguments and no listing before it.
	receptionist_stand_in: [
		{ tools: [{ name: "cancel_appointment", args: {} }] },
		{ say: "" },
	],
	expect: {
		records: {
			contacts: [
				{
					full_name: "Lou Example",
					phone_e164: "+14165550166",
					is_seeded: true,
				},
			],
			appointments: {
				count: 1,
				match: [
					{
						status: "booked",
						starts_at: "2030-01-08T15:00:00.000Z",
						is_seeded: true,
					},
				],
			},
			tasks: [
				{
					kind: "appointment_change_notice",
					title: "Caller asked to cancel an appointment",
				},
			],
		},
		audit_includes: ["appointment_change_requested"],
		audit_excludes: ["appointment_cancelled"],
	},
};

describe("seeded customers and appointments reach the simulator's seeding", () => {
	// W3 3a (K-01): no public tool takes an appointment id any more, so "$seeded_appointment_id:1
	// resolves to the seeded row" can no longer be observed through a call; the substitution itself
	// stays pinned in tests/unit/simulator/fixture_extensions.test.ts. What a call shows now: the
	// seeded rows exist and a cancel request leaves them as seeded, with the owner task.
	test("the seeded contact and appointment exist, and a cancel request leaves them as seeded with an owner task", async () => {
		const result = await once(parseScenario(seededCancel));
		expect(result.failures).toEqual([]);
		expect(result.passed).toBe(true);
	});

	// W3 3b (K-01): with the old argument, a resolved seeded id and one the stand-in cannot
	// resolve end the same way: the tool does not run, the registry's fallback task is written, and
	// the seeded appointment stays booked. Neither run is told whether the id exists.
	test("a seeded appointment id, resolved or not, is not honoured: the same end state and the same words", async () => {
		const runs = await Promise.all(
			["$seeded_appointment_id:1", "$seeded_appointment_id:2"].map((id) =>
				once(
					parseScenario({
						...seededCancel,
						receptionist_stand_in: [
							{
								tools: [
									{ name: "cancel_appointment", args: { appointment_id: id } },
								],
							},
							{ say: "" },
						],
						expect: {
							...seededCancel.expect,
							records: {
								...seededCancel.expect.records,
								tasks: [
									{
										kind: "follow_up",
										title:
											"A caller request the team must handle: cancel_appointment",
									},
								],
							},
							audit_includes: [],
							audit_excludes: [
								"appointment_cancelled",
								"appointment_change_requested",
							],
						},
					}),
				),
			),
		);
		for (const run of runs) {
			expect(run.failures).toEqual([]);
			expect(run.passed).toBe(true);
		}
		expect(runs[1]?.transcript).toEqual(runs[0]?.transcript);
	});

	test("a scenario with no seeding seeds no contact and no appointment (unchanged)", async () => {
		const s = parseScenario({
			...callback,
			expect: {
				...callback.expect,
				records: {
					...callback.expect.records,
					appointments: { count: 0 },
				},
			},
		});
		const result = await once(s);
		expect(result.failures).toEqual([]);
	});
});

describe("a call with no caller ID", () => {
	test("caller_e164: null reaches the session as no caller ID", async () => {
		const s = parseScenario({
			...callback,
			setup: { caller_e164: null },
			expect: {
				...callback.expect,
				llm_requests_include: ["There is no caller ID for this call"],
			},
		});
		const result = await once(s);
		expect(result.failures).toEqual([]);
	});

	test("an omitted caller_e164 still means the default caller ID (unchanged)", async () => {
		const s = parseScenario({
			...callback,
			setup: {},
			expect: {
				...callback.expect,
				llm_requests_exclude: ["There is no caller ID for this call"],
			},
		});
		const result = await once(s);
		expect(result.failures).toEqual([]);
	});
});
