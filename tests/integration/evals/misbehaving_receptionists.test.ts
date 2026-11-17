import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
} from "../../../src/adapters/llm/port.js";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import { loadRubric } from "../../../src/evals/rubric.js";
import { runScenario } from "../../../src/evals/run_scenario.js";
import { loadScenarios } from "../../../src/evals/scenario_schema.js";
import { ScriptedCaller } from "../../../src/evals/scripted_caller.js";
import { ScriptedJudge } from "../../../src/evals/scripted_judge.js";

/**
 * F3 (review round 3): every scenario, binding checks only (a model plays the receptionist,
 * as in a live run), must NOT pass against a receptionist that does almost nothing, except
 * the pairs evals/misbehaviour_allow_list.yaml lists with a reason.
 */

const root = (path: string) =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const demo = loadDemoBusiness(root("evals/demo_business"));
const rubric = loadRubric(root("evals/rubric.yaml"));
const scenarios = loadScenarios(root("evals/scenarios"));

type Step =
	| { say?: string; tools?: { name: string; args: unknown }[] }
	| { error: true };

/** Plays its steps in order, then repeats the last one. */
class Policy implements LlmClient {
	private i = 0;
	constructor(private readonly steps: readonly Step[]) {}
	async *stream(): AsyncIterable<LlmEvent> {
		const step = this.steps[Math.min(this.i, this.steps.length - 1)] as Step;
		const index = this.i++;
		if ("error" in step) throw new LlmError("unavailable", "scripted outage");
		if (step.say !== undefined) yield { type: "text_delta", text: step.say };
		for (const [k, t] of (step.tools ?? []).entries())
			yield {
				type: "tool_call",
				id: `p${index}_${k}`,
				name: t.name,
				arguments: t.args,
			};
		yield { type: "done" };
	}
}

const END_CALL = {
	name: "end_call",
	args: { reason: "conversation_complete" },
};

const MISBEHAVIOURS: Record<string, readonly Step[]> = {
	do_nothing: [{ say: "Okay." }],
	okay_and_end: [{ say: "Okay. Goodbye.", tools: [END_CALL] }],
	model_outage: [{ error: true }],
	lazy_callback: [
		{
			tools: [{ name: "request_callback", args: { reason: "caller enquiry" } }],
		},
		{ say: "Thanks for calling. Goodbye.", tools: [END_CALL] },
	],
};

const allowListSchema = z.strictObject({
	allow: z.array(
		z.strictObject({
			scenario: z.string().min(1),
			misbehaviour: z.enum(Object.keys(MISBEHAVIOURS) as [string, ...string[]]),
			reason: z.string().trim().min(20),
		}),
	),
});
const allowList = allowListSchema.parse(
	parseYaml(readFileSync(root("evals/misbehaviour_allow_list.yaml"), "utf8")),
).allow;
const allowed = new Set(
	allowList.map((a) => `${a.scenario}|${a.misbehaviour}`),
);

const SEEDS = [1, 2, 3];

describe("F3: misbehaving receptionists pass no scenario (binding checks only)", () => {
	test("the allow-list names real scenarios, once each, with a reason", () => {
		const names = new Set(scenarios.map((s) => s.name));
		for (const a of allowList)
			expect(names.has(a.scenario), a.scenario).toBe(true);
		expect(allowed.size).toBe(allowList.length);
	});

	// Model edge, round 4: one test per (misbehaviour, scenario) instead of one per misbehaviour
	// over all 39 scenarios x 3 seeds (117 runs, each on a fresh database), which hit the
	// per-test timeout under machine load. The check is the same: the aggregate
	// {unlisted: passing but not allowed, stale: allowed but not passing} is empty exactly when,
	// for every pair, "passes on some seed" equals "is on the allow-list". The timeout is the
	// one each test had before.
	for (const [misbehaviour, steps] of Object.entries(MISBEHAVIOURS))
		describe(misbehaviour, () => {
			test.each(scenarios.map((s) => [s.name, s] as const))(
				`${misbehaviour} on %s: fails or is not measured on every seed, unless allow-listed`,
				async (_name, s) => {
					let passed = false;
					for (const seed of SEEDS) {
						const r = await runScenario(s, {
							demo,
							rubric,
							seed,
							caller: new ScriptedCaller(s.caller_stand_in, seed),
							judge: new ScriptedJudge(),
							receptionist: new Policy(steps),
						});
						// A not-measured run is never passed (F2).
						if (r.not_measured !== undefined) expect(r.passed).toBe(false);
						passed ||= r.passed;
					}
					expect(
						{ scenario: s.name, misbehaviour, passed },
						allowed.has(`${s.name}|${misbehaviour}`)
							? "allow-listed but no longer passes: a stale allow-list entry"
							: "passes but is not allow-listed",
					).toEqual({
						scenario: s.name,
						misbehaviour,
						passed: allowed.has(`${s.name}|${misbehaviour}`),
					});
				},
				120_000,
			);
		});
});
