// P6b-1, layer L5 (docs/audits/2026-11-30-idempotency-audit.md, section 0): the owner restart
// guard. A tool call whose `tool_call` step was written before the process stopped, with no
// result recorded, may have run. On resume an un-gated write is answered
// `interrupted_may_have_run` and is not run again; a read is simply run again.
//
// The crash: the real tool runs (its effect is in the database), then the runner is closed
// before the result is recorded. The registry's execute is wrapped only to hold that moment
// open until the shutdown; the registry, the tool and the guard are the real ones.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { tasks } from "../../../src/db/schema.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { listSteps } from "../../../src/services/owner/agent_runs.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type { OwnerToolRegistry } from "../../../src/tools/owner/registry.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { createRunner, delegate, finished, RoleLlm, until } from "./support.js";

let deps: TestDeps;
let runner: OwnerRunner | undefined;
beforeEach(async () => {
	deps = await createTestDeps({});
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

/**
 * The owner registry, with `tool` stopping the process once: the first time it runs, it runs
 * for real and then does not return until the runner shuts down, so no result is recorded.
 */
function crashingOnce(tool: string): {
	registry: OwnerToolRegistry;
	runs: () => number;
} {
	const registry = createOwnerRegistry();
	const real = registry.execute.bind(registry);
	let runs = 0;
	registry.execute = async (ctx, call, approval_id) => {
		const result = await real(ctx, call, approval_id);
		if (call.name !== tool) return result;
		runs++;
		if (runs === 1)
			await new Promise<void>((resolve) => {
				if (ctx.signal.aborted) resolve();
				else
					ctx.signal.addEventListener("abort", () => resolve(), { once: true });
			});
		return result;
	};
	return { registry, runs: () => runs };
}

const steps = async (task_id: string, tool: string, kind: string) =>
	(await listSteps(deps, task_id)).filter(
		(s) => s.tool_name === tool && s.kind === kind,
	);

const TASK_ARGS = {
	kind: "follow_up",
	title: "Call back about the deck stain",
};

describe("the owner restart guard (L5)", () => {
	test("an un-gated write cut off by a restart is answered interrupted_may_have_run and not run again", async () => {
		const script = () => ({
			orchestrator: [...delegate("clerk", ["create_task"]), "All done."],
			clerk: [
				{ calls: [{ name: "create_task", args: TASK_ARGS }] },
				"Checked the list.",
			],
		});
		const { registry, runs } = crashingOnce("create_task");
		runner = createRunner(deps, new RoleLlm(script()), { registry });
		const submitted = await runner.submit("add the follow-up", "terminal");
		if (!submitted.ok) throw new Error(submitted.code);
		const id = submitted.task_id;
		await until("create_task to run", async () => runs() === 1 || undefined);
		await runner.close();
		runner = undefined;

		// The crash window: the task row exists, the call was started, no result was recorded.
		const crm = () =>
			deps.db.select().from(tasks).where(eq(tasks.title, TASK_ARGS.title));
		expect(await crm()).toHaveLength(1);
		expect(await steps(id, "create_task", "tool_call")).toHaveLength(1);
		expect(await steps(id, "create_task", "tool_result")).toHaveLength(0);

		const s = script();
		const after = new RoleLlm({
			orchestrator: s.orchestrator.slice(2),
			clerk: s.clerk.slice(1),
		});
		runner = createRunner(deps, after, { registry });
		expect(await runner.resume()).toBe(1);
		expect((await finished(deps, id)).state).toBe("done");

		expect(runs()).toBe(1);
		expect(await crm()).toHaveLength(1);
		const results = await steps(id, "create_task", "tool_result");
		expect(results.map((r) => r.result)).toEqual([
			expect.objectContaining({
				status: "error",
				code: "interrupted_may_have_run",
			}),
		]);
		// The agent is told, so it can check instead of repeating.
		expect(JSON.stringify(after.of("clerk")[0]?.messages)).toContain(
			"interrupted_may_have_run",
		);
	});

	test("a read cut off by a restart is run again", async () => {
		const script = () => ({
			orchestrator: [...delegate("reader", ["list_tasks"]), "All done."],
			reader: [{ calls: [{ name: "list_tasks", args: {} }] }, "Listed."],
		});
		const { registry, runs } = crashingOnce("list_tasks");
		runner = createRunner(deps, new RoleLlm(script()), { registry });
		const submitted = await runner.submit("list my tasks", "terminal");
		if (!submitted.ok) throw new Error(submitted.code);
		const id = submitted.task_id;
		await until("list_tasks to run", async () => runs() === 1 || undefined);
		await runner.close();
		runner = undefined;
		expect(await steps(id, "list_tasks", "tool_call")).toHaveLength(1);
		expect(await steps(id, "list_tasks", "tool_result")).toHaveLength(0);

		const s = script();
		const after = new RoleLlm({
			orchestrator: s.orchestrator.slice(2),
			reader: s.reader.slice(1),
		});
		runner = createRunner(deps, after, { registry });
		expect(await runner.resume()).toBe(1);
		expect((await finished(deps, id)).state).toBe("done");

		expect(runs()).toBe(2);
		const results = await steps(id, "list_tasks", "tool_result");
		expect(results.map((r) => r.result)).toEqual([
			expect.objectContaining({ status: "ok" }),
		]);
		expect(JSON.stringify(after.of("reader")[0]?.messages)).not.toContain(
			"interrupted_may_have_run",
		);
	});
});
