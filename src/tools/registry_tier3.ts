import type { TaskKind } from "../domain/shared/enums.js";
import { recordAudit } from "../services/audit.js";
import { upsertTaskForCall } from "../services/intake.js";
import { isTaskOfCall } from "../services/tasks.js";
import { FOLLOW_UP_TASK_TITLE, TIER3_LINES } from "./outcome_lines.js";
import { errorClass, notCompleted } from "./registry_checks.js";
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
 * Review T3-5: the only kinds of task a tier-3 request's `task_id` may name: the change notice a
 * tier-3 tool writes, and the registry's own fallback kind.
 */
const TIER3_TASK_KINDS: readonly TaskKind[] = Object.freeze<TaskKind[]>([
	"appointment_change_notice",
	"follow_up",
]);

/**
 * The owner-task outcome of a tier-3 request: `{ status: "ok", code: "owner_task", data: {
 * task_id }, speak }`, and nothing else of `result` (its status, code, data, effects and words
 * are dropped).
 *
 * - `task_id` is the tool's only when it names an OPEN task of THIS call of one of
 *   `TIER3_TASK_KINDS` (`isTaskOfCall`, review T3-5). Otherwise the registry writes one (see
 *   `writeTier3FallbackTask`).
 * - `speak` is the tool's only when it is one of `TIER3_LINES`; otherwise `tier3Line`.
 *
 * Review T3-3: it never throws. When the owner's task cannot be written (or anything else in it
 * fails), the outcome is the registry's existing failed-write outcome, `notCompleted("internal")`:
 * the fixed "didn't go through" line, never a line that says the request was passed on. It is
 * backed by the H1 callback task when that write still works, and the failure is audited
 * (`tier3_task_failed`: the tool's name, the error's class, whether the H1 task was written).
 *
 * `ctx` is the registry's bound context (the caller ID stored on the call row, H-1). `result` is
 * what the registry would otherwise store: the tool's own result, `invalid_arguments` (the tool
 * did not run) or `internal` (it threw, or did not resolve an object).
 */
export async function reduceTier3(
	ctx: ToolContext,
	tool_name: string,
	result: ToolResult,
): Promise<ToolResult> {
	try {
		return await ownerTaskOutcome(ctx, tool_name, result);
	} catch (error) {
		return failedOwnerTask(ctx, tool_name, error);
	}
}

async function ownerTaskOutcome(
	ctx: ToolContext,
	tool_name: string,
	result: ToolResult,
): Promise<ToolResult> {
	const call_id = ctx.call.call_id;
	const claimed = result.data?.task_id;
	const task_id = (await isTaskOfCall(
		ctx.deps,
		call_id,
		claimed,
		TIER3_TASK_KINDS,
	))
		? (claimed as string)
		: await writeTier3FallbackTask(ctx, tool_name);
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

/**
 * The registry's own task for a tier-3 request: kind `follow_up` (never `callback`, which would
 * promise a call back), `tier3FallbackTaskTitle(tool_name)`, one OPEN task per tool name per call
 * (`open_kind_and_title`: a closed one is left as it is, review T3-6), body `Tool: <name>. Call:
 * <call_id>.` (never the model's arguments or the caller's words).
 */
async function writeTier3FallbackTask(
	ctx: ToolContext,
	tool_name: string,
): Promise<string> {
	const call_id = ctx.call.call_id;
	const { task_id } = await upsertTaskForCall(ctx.deps, call_id, {
		kind: "follow_up",
		title: tier3FallbackTaskTitle(tool_name),
		body: `Tool: ${tool_name}. Call: ${call_id}.`,
		match: "open_kind_and_title",
	});
	return task_id;
}

/**
 * T3-3: the closed failure of a tier-3 request whose owner task could not be written. Each write
 * here is tried and its failure swallowed, so nothing leaves the reduction; a database outage
 * still reaches the session through the registry's next write (it spools the call).
 */
async function failedOwnerTask(
	ctx: ToolContext,
	tool_name: string,
	error: unknown,
): Promise<ToolResult> {
	const call_id = ctx.call.call_id;
	const follow_up_written = await upsertTaskForCall(ctx.deps, call_id, {
		kind: "callback",
		title: FOLLOW_UP_TASK_TITLE,
		body: `Tool: ${tool_name}. Outcome: error/internal. Call: ${call_id}.`,
		match: "kind_and_title",
		actor: "system",
	}).then(
		() => true,
		() => false,
	);
	await recordAudit(ctx.deps.db, {
		actor_type: "receptionist",
		action: "tier3_task_failed",
		call_id,
		data: { tool_name, error_class: errorClass(error), follow_up_written },
		at: ctx.deps.clock.now(),
	}).catch(() => {});
	return notCompleted("internal");
}

/**
 * Review T3-4: a tier-3 call the session refused before it reached `execute`
 * (`one_proposal_per_turn`, `proposal_not_open`) is still a request, so it gets the registry's
 * fallback task (fixed title and body, nothing of the arguments). Nothing is spoken: the read-back
 * stays the last thing said. Never throws: a failed write is audited (`tier3_task_failed`, the
 * error's class only) and the call goes on. `ctx` is the registry's bound context; the registry
 * (`ToolRegistry.noteRefused`) decides that the name is a tier-3 tool.
 */
export async function noteRefusedTier3(
	ctx: ToolContext,
	tool_name: string,
): Promise<void> {
	try {
		await writeTier3FallbackTask(ctx, tool_name);
	} catch (error) {
		await recordAudit(ctx.deps.db, {
			actor_type: "receptionist",
			action: "tier3_task_failed",
			call_id: ctx.call.call_id,
			data: {
				tool_name,
				error_class: errorClass(error),
				follow_up_written: false,
			},
			at: ctx.deps.clock.now(),
		}).catch(() => {});
	}
}
