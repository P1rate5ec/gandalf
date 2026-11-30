// The owner agent keeps the prompt-cache split of every model turn (C2b). Unit C2 made the LLM
// done event's usage carry cache_read_tokens and cache_write_tokens and added cacheHitRate and
// summarizeCache (src/context/cache_metrics.ts); the owner side kept only input and output.
//
// Seam pinned here (no new table, no migration): the existing per-turn record, the `model` row
// of owner_agent_steps (appendStep in src/owner/agent.ts), keeps in its `result` jsonb exactly
// `{ usage: { input_tokens, output_tokens, cache_read_tokens, cache_write_tokens } }`: integers,
// 0 for a part the provider did not report (never undefined, never missing). Per task, the
// summary is a pure function over listSteps rows, `taskCacheSummary(steps)` in
// src/owner/cache_usage.ts (new), equal to summarizeCache over those usages; a model row with
// no such usage (written before this change, or erased by retention) and every non-model row
// are skipped. Budgets are unchanged: input_tokens stays the whole prompt (ME-12, the C2
// ruling). Numbers only: no prompt, request or model text in the usage record. Scripted model.
import { afterEach, beforeEach, expect, test } from "vitest";
import type {
	LlmClient,
	LlmEvent,
	LlmRequest,
} from "../../../src/adapters/llm/port.js";
import {
	type CacheSample,
	summarizeCache,
} from "../../../src/context/cache_metrics.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { listSteps } from "../../../src/services/owner/agent_runs.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import { createRunner, finished, roleOf } from "./support.js";

/** The new pure summary: loaded per test so each test fails on its own. */
const load = () => import("../../../src/owner/cache_usage.js");

/** Markers that must never reach a usage record. */
const REQUEST = "Look up contacts for MARKER_REQUEST_QUILL please";
const MODEL_TEXT = "MARKER_MODEL_OKAPI all done";

type Usage = Extract<LlmEvent, { type: "done" }>["usage"];

/** One orchestrator turn: a read-only lookup call, or final text; with this usage. */
interface ScriptedTurn {
	final: boolean;
	usage: Usage;
}

/**
 * An orchestrator whose every turn reports the given usage. Other roles (none expected with
 * default budgets) answer "ok" with no usage.
 */
class UsageLlm implements LlmClient {
	readonly requests: LlmRequest[] = [];
	private at = 0;
	constructor(private readonly turns: ScriptedTurn[]) {}
	async *stream(request: LlmRequest): AsyncGenerator<LlmEvent> {
		this.requests.push(structuredClone(request));
		if (roleOf(request) !== "orchestrator") {
			yield { type: "text_delta", text: "ok" };
			yield { type: "done" };
			return;
		}
		const turn = this.turns[Math.min(this.at, this.turns.length - 1)];
		const n = this.at++;
		if (turn === undefined) throw new Error("no scripted turn");
		if (turn.final) yield { type: "text_delta", text: MODEL_TEXT };
		else
			yield {
				type: "tool_call",
				id: `usage_call_${n}`,
				name: "find_tools",
				arguments: { query: "contacts" },
			};
		yield turn.usage === undefined
			? { type: "done" }
			: { type: "done", usage: turn.usage };
	}
}

/** Full split; no split reported; cold with a write; no usage reported at all (estimated). */
const FOUR_TURNS: ScriptedTurn[] = [
	{
		final: false,
		usage: {
			input_tokens: 1000,
			output_tokens: 50,
			cache_read_tokens: 800,
			cache_write_tokens: 100,
		},
	},
	{ final: false, usage: { input_tokens: 1200, output_tokens: 30 } },
	{
		final: false,
		usage: {
			input_tokens: 500,
			output_tokens: 10,
			cache_read_tokens: 0,
			cache_write_tokens: 400,
		},
	},
	{ final: true, usage: undefined },
];

const USAGE_KEYS = [
	"cache_read_tokens",
	"cache_write_tokens",
	"input_tokens",
	"output_tokens",
];

let deps: TestDeps;
let runner: OwnerRunner | undefined;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

async function runTask(
	turns: ScriptedTurn[],
	over: Parameters<typeof createRunner>[2] = {},
) {
	runner = createRunner(deps, new UsageLlm(turns), over);
	const submitted = await runner.submit(REQUEST, "terminal");
	if (!submitted.ok) throw new Error("not submitted");
	const task = await finished(deps, submitted.task_id);
	const steps = await listSteps(deps, submitted.task_id);
	return { task_id: submitted.task_id, task, steps };
}

const modelSteps = (steps: Awaited<ReturnType<typeof listSteps>>) =>
	steps.filter((s) => s.kind === "model");

const usageOf = (step: { result: unknown }): Record<string, unknown> =>
	((step.result as { usage?: Record<string, unknown> } | null)?.usage ??
		{}) as Record<string, unknown>;

test("each model turn's step keeps the cache split; a part not reported is 0, never undefined", async () => {
	const { task, steps } = await runTask(FOUR_TURNS);
	expect(task.state).toBe("done");
	const model = modelSteps(steps);
	expect(model).toHaveLength(4);
	const usages = model.map(usageOf);
	expect(usages.slice(0, 3)).toEqual([
		{
			input_tokens: 1000,
			output_tokens: 50,
			cache_read_tokens: 800,
			cache_write_tokens: 100,
		},
		{
			input_tokens: 1200,
			output_tokens: 30,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
		},
		{
			input_tokens: 500,
			output_tokens: 10,
			cache_read_tokens: 0,
			cache_write_tokens: 400,
		},
	]);
	// No usage at all: the counts are estimated as before, and the split is 0.
	const last = usages[3] ?? {};
	expect(Object.keys(last).sort()).toEqual(USAGE_KEYS);
	expect(last.cache_read_tokens).toBe(0);
	expect(last.cache_write_tokens).toBe(0);
	expect(Number.isSafeInteger(last.input_tokens)).toBe(true);
	expect(last.input_tokens as number).toBeGreaterThan(0);
	expect(Number.isSafeInteger(last.output_tokens)).toBe(true);
	// The task's own counters agree with the stored turns: input is the whole prompt.
	const sum = (key: string) =>
		usages.reduce((total, u) => total + (u[key] as number), 0);
	expect(task.input_tokens).toBe(sum("input_tokens"));
	expect(task.output_tokens).toBe(sum("output_tokens"));
});

test("the usage record holds the four counts and nothing else: no prompt, request or model text", async () => {
	const { steps } = await runTask(FOUR_TURNS);
	const model = modelSteps(steps);
	expect(model.length).toBeGreaterThan(0);
	for (const step of model) {
		expect(step.result).not.toBeNull();
		expect(Object.keys(step.result as object)).toEqual(["usage"]);
		const usage = usageOf(step);
		expect(Object.keys(usage).sort()).toEqual(USAGE_KEYS);
		for (const value of Object.values(usage)) {
			expect(Number.isSafeInteger(value)).toBe(true);
			expect(value as number).toBeGreaterThanOrEqual(0);
		}
		const stored = JSON.stringify(step.result);
		expect(stored).not.toContain("MARKER_REQUEST_QUILL");
		expect(stored).not.toContain("MARKER_MODEL_OKAPI");
		expect(stored).not.toContain("contacts");
		// A model step has no arguments of its own.
		expect(step.args).toBeNull();
	}
});

test("the task budget still counts input_tokens as the whole prompt, and the turns it saw keep their split", async () => {
	// Turn 1: 1000 in (800 of it from the cache) + 50 out = 1050; turn 2: 1200 + 30 more = 2280.
	// Counting the whole prompt, 2280 >= 2000 stops the task before turn 3; counting only the
	// uncached part (150 after turn 1, 1380 after turn 2) would not.
	const { task, steps } = await runTask(FOUR_TURNS, {
		budgets: { task_tokens: 2000 },
	});
	expect(task.error_code).toBe("task_tokens");
	expect(task.turn_count).toBe(2);
	expect(task.input_tokens).toBe(2200);
	expect(task.output_tokens).toBe(80);
	expect(modelSteps(steps).map(usageOf)).toEqual([
		{
			input_tokens: 1000,
			output_tokens: 50,
			cache_read_tokens: 800,
			cache_write_tokens: 100,
		},
		{
			input_tokens: 1200,
			output_tokens: 30,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
		},
	]);
});

test("taskCacheSummary over a task's steps is summarizeCache over its model turns", async () => {
	const { taskCacheSummary } = await load();
	const { steps } = await runTask(FOUR_TURNS);
	const samples = modelSteps(steps).map(
		(s) => usageOf(s) as unknown as CacheSample,
	);
	const summary = taskCacheSummary(steps);
	expect(summary).toEqual(summarizeCache(samples));
	expect(summary.turns).toBe(4);
	expect(summary.read_tokens).toBe(800);
	expect(summary.write_tokens).toBe(500);
	// Turns 2, 3 and 4 had a prompt and read nothing from the cache.
	expect(summary.cold_turns).toBe(3);
	expect(summary.hit_rate_mean).toBeCloseTo(0.8 / 4, 10);
});

test("taskCacheSummary skips non-model rows and model rows without a usage record", async () => {
	const { taskCacheSummary } = await load();
	const usage = {
		input_tokens: 400,
		output_tokens: 5,
		cache_read_tokens: 300,
		cache_write_tokens: 0,
	};
	const rows = [
		{ kind: "model", result: { usage } },
		// Written before this change, or erased by retention.
		{ kind: "model", result: null },
		{ kind: "model", result: { usage: { input_tokens: "400" } } },
		// A tool row whose result happens to look like usage is not a model turn.
		{ kind: "tool", result: { usage } },
	];
	const summary = taskCacheSummary(rows);
	expect(summary).toEqual(summarizeCache([usage]));
	expect(taskCacheSummary([])).toEqual(summarizeCache([]));
});
