import { upsertTaskForCall } from "../services/intake.js";
import { isTaskOfCall } from "../services/tasks.js";
import { TIER3_LINES } from "./outcome_lines.js";
import { tier3Line } from "./tier3_lines.js";
import type { ToolContext, ToolResult } from "./types.js";

/*
 * Wave 3 task 3b (K-01, "tier 3 always yields an owner task"), part of the registry module
 * (C-4: `registry.ts` and its `registry_*.ts` files). The registry passes EVERY outcome of a
 * tier-3 tool through `reduceTier3` before the invocation is stored: a result, a throw, and
 * arguments that fail validation (the tool then never ran).
 */

/** The title of the task the registry writes when a tier-3 tool wrote none: one per tool name. */
export function tier3FallbackTaskTitle(tool_name: string): string {
	return `A caller request the team must handle: ${tool_name}`;
}

/** The one tier-3 tool that asks about what is booked; every other one asks for a change. */
const LIST_TOOL = "get_my_appointments";

/**
 * The owner-task outcome of a tier-3 request: `{ status: "ok", code: "owner_task", data: {
 * task_id }, speak }`, and nothing else of `result` (its status, code, data, effects and words
 * are dropped).
 *
 * - `task_id` is the tool's only when it names a task row of THIS call (`isTaskOfCall`).
 *   Otherwise the registry writes one: kind `follow_up` (never `callback`, which would promise a
 *   call back), `tier3FallbackTaskTitle(tool_name)`, `match: "kind_and_title"` (one per tool name
 *   per call), body `Tool: <name>. Call: <call_id>.` (never the model's arguments).
 * - `speak` is the tool's only when it is one of `TIER3_LINES`; otherwise `tier3Line`.
 *
 * `ctx` is the registry's bound context (the caller ID stored on the call row, H-1). `result` is
 * what the registry would otherwise store: the tool's own result, `invalid_arguments` (the tool
 * did not run) or `internal` (it threw).
 */
export async function reduceTier3(
	ctx: ToolContext,
	tool_name: string,
	result: ToolResult,
): Promise<ToolResult> {
	const call_id = ctx.call.call_id;
	const claimed = result.data?.task_id;
	const task_id = (await isTaskOfCall(ctx.deps, call_id, claimed))
		? (claimed as string)
		: (
				await upsertTaskForCall(ctx.deps, call_id, {
					kind: "follow_up",
					title: tier3FallbackTaskTitle(tool_name),
					body: `Tool: ${tool_name}. Call: ${call_id}.`,
					match: "kind_and_title",
				})
			).task_id;
	const own = result.speak;
	const speak =
		typeof own === "string" && TIER3_LINES.includes(own)
			? own
			: await tier3Line(
					ctx,
					tool_name,
					tool_name === LIST_TOOL ? "list" : "change",
				);
	return { status: "ok", code: "owner_task", data: { task_id }, speak };
}
