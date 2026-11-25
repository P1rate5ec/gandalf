import { decideOwnerApproval } from "../../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	proposeApproval,
} from "../../../src/services/owner/agent_approvals.js";
import { createRun } from "../../../src/services/owner/agent_runs.js";
import { createTask } from "../../../src/services/owner/agent_tasks.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type {
	OwnerToolContext,
	OwnerToolResult,
} from "../../../src/tools/owner/types.js";
import type { TestDeps } from "../services/support.js";

export interface Bench {
	readonly task_id: string;
	gate(name: string, args: unknown): string;
	/** Runs it; a gated call runs only after the owner's yes to its exact bytes. */
	run(
		name: string,
		args?: unknown,
		/** Happens after the yes and before the act. */
		between?: () => Promise<unknown>,
	): Promise<OwnerToolResult>;
	/** What the owner was last asked to approve. */
	asked(): Record<string, unknown>;
	/** The one line of it that is read out. */
	said(): string;
	/** Tries it with no approval. */
	bare(name: string, args?: unknown): Promise<OwnerToolResult>;
	ctx: OwnerToolContext;
}

/** One task and one run, and every owner tool in hand. */
export async function toolBench(
	deps: TestDeps,
	extra: Partial<OwnerToolContext> = {},
	/** The owner's own words. */
	request = "test",
): Promise<Bench> {
	const registry = createOwnerRegistry();
	const task_id = await createTask(deps, {
		request,
		source: "terminal",
		runner_id: "r1",
	});
	const { run } = await createRun(deps, {
		task_id,
		title: "The assistant",
		brief: "b",
		messages: [],
	});
	let n = 0;
	const asked: string[] = [];
	const ctx: OwnerToolContext = {
		deps,
		task_id,
		run_id: run.id,
		call_key: "1.0",
		signal: new AbortController().signal,
		control: {
			dispatch: async () => ({ status: "ok" }),
			ask: async () => ({ status: "ok" }),
			grantableTools: () => registry.names(),
		},
		...extra,
	};
	const prepare = (name: string, args: unknown) => {
		const p = registry.prepare(registry.names(), name, args);
		return p.ok ? p.call : p.result;
	};
	return {
		task_id,
		ctx,
		gate(name, args) {
			const call = prepare(name, args);
			return "gate" in call ? call.gate : (call.code ?? "refused");
		},
		async bare(name, args = {}) {
			const call = prepare(name, args);
			return "gate" in call ? registry.execute(ctx, call) : call;
		},
		said: () => asked[1] ?? "",
		asked: () => JSON.parse(asked[0] ?? "null") as Record<string, unknown>,
		async run(name, args = {}, between) {
			const call = prepare(name, args);
			if (!("gate" in call)) return call;
			const here = { ...ctx, call_key: `c${++n}` };
			if (call.gate === "run") return registry.execute(here, call);
			const bound = await registry.bind(here, call);
			if (!bound.ok) return bound.result;
			asked.splice(
				0,
				asked.length,
				bound.call.payload_text,
				bound.call.summary,
			);
			const proposed = await proposeApproval(deps, {
				task_id,
				run_id: run.id,
				tool_call_id: here.call_key,
				action: call.name,
				payload_text: bound.call.payload_text,
				summary: bound.call.summary,
			});
			if (!proposed.ok) throw new Error(proposed.error.code);
			const approval = await getApproval(deps, proposed.value.approval_id);
			if (approval === undefined) throw new Error("no approval");
			const decided = await decideOwnerApproval(deps, {
				approval_id: approval.id,
				shown_sha256: approval.payload_sha256,
				answer: "approve",
				via: "inspection_ui",
			});
			if (!decided.ok) throw new Error("not decided");
			await between?.();
			return registry.execute(here, bound.call, approval.id);
		},
	};
}
