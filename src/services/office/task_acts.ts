import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { followUpTaskKeys, tasks } from "../../db/schema.js";
import { canTransitionTask } from "../../domain/lead/machines.js";
import { redactCardNumbers } from "../../domain/safety/redact_card_numbers.js";
import type { TaskStatus } from "../../domain/shared/enums.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	type ActResult,
	already,
	isOpenTask,
	isStale,
	NOT_FOUND,
	notAllowed,
	STALE,
} from "./act_common.js";
import { endOfDay } from "./days.js";

/*
 * Done, Cancel and Add a task, from the owner's page (F-03a). Done and Cancel are final (the
 * machine has no way back; "Add a task" covers it). An urgent task is closed on its own page
 * (urgent_close.ts) and a held STOP is settled on its own (holds.ts): neither is closed here.
 * Every act is one transaction under the task's row lock; a refusal writes nothing. Audit rows
 * name the id and the kind, never a word of the task.
 */

/** The reasons settled in holds.ts, never by Done or Cancel (FL-106). */
export const HOLD_REASONS = [
	"opt_out_uncertain",
	"opt_out_unattributed",
] as const;

export const URGENT_ELSEWHERE = "Close an urgent item on its own page.";
export const SETTLE_FIRST = "Settle this first.";

const MAX_TITLE = 200;
const MAX_BODY = 2000;

/** True when a key the engine raised this task under is a hold. */
export async function isHoldTask(
	db: ServiceDeps["db"],
	task_id: string,
): Promise<boolean> {
	const [key] = await db
		.select({ reason: followUpTaskKeys.reason })
		.from(followUpTaskKeys)
		.where(
			and(
				eq(followUpTaskKeys.taskId, task_id),
				inArray(followUpTaskKeys.reason, [...HOLD_REASONS]),
			),
		)
		.limit(1);
	return key !== undefined;
}

function closeTask(
	to: "done" | "cancelled",
	action: "task_completed" | "task_cancelled",
) {
	return (
		deps: ServiceDeps,
		input: { task_id: string; seen_ms: number },
	): Promise<ActResult<{ task_id: string }>> => {
		if (!isUuid(input.task_id)) return Promise.resolve(NOT_FOUND);
		return inTransaction(deps, async (tx) => {
			const [task] = await tx
				.select()
				.from(tasks)
				.where(eq(tasks.id, input.task_id))
				.for("update");
			if (task === undefined) return NOT_FOUND;
			if (!isOpenTask(task.status)) return already(task.status);
			if (isStale(task, input.seen_ms)) return STALE;
			if (task.kind === "urgent") return notAllowed(URGENT_ELSEWHERE);
			if (await isHoldTask(tx, task.id)) return notAllowed(SETTLE_FIRST);
			if (!canTransitionTask(task.status as TaskStatus, to, "owner"))
				return notAllowed("This task cannot be changed now.");
			const now = deps.clock.now();
			await tx
				.update(tasks)
				.set({ status: to, updatedAt: now })
				.where(eq(tasks.id, task.id));
			await recordAudit(tx, {
				actor_type: "owner",
				action,
				entity_type: "task",
				entity_id: task.id,
				call_id: task.callId,
				data: { kind: task.kind },
				at: now,
			});
			return { ok: true, value: { task_id: task.id } };
		});
	};
}

/** Done: an open or started task, not urgent and not a hold, as the form showed it. */
export const finishTask = closeTask("done", "task_completed");

/** Cancel: the same rules as Done. */
export const cancelTask = closeTask("cancelled", "task_cancelled");

const ADD_KINDS = ["callback", "follow_up"] as const;
const isDay = (value: string) => z.iso.date().safeParse(value).success;
const hasCard = (value: string) => redactCardNumbers(value).redactions > 0;

/**
 * Add a task. The form's own id, made as the page was made, is the task's id: a second click of
 * the same form adds nothing and says so, and an id already taken changes nothing of that task.
 * A due day is the end of that day in the business's zone; with no zone a day is refused.
 */
export async function addTask(
	deps: ServiceDeps,
	input: {
		form_id: string;
		kind: "callback" | "follow_up";
		title: string;
		body: string;
		due_on: string;
	},
): Promise<ActResult<{ task_id: string }>> {
	if (!isUuid(input.form_id))
		return notAllowed("The form was not complete. Look again.");
	if (!(ADD_KINDS as readonly string[]).includes(input.kind))
		return notAllowed("Choose a call back or a follow-up.");
	const title = input.title.trim();
	const body = input.body.trim();
	if (title.length === 0 || title.length > MAX_TITLE)
		return notAllowed("Write a title of 1 to 200 characters.");
	if (body.length > MAX_BODY)
		return notAllowed("Write at most 2,000 characters.");
	if (hasCard(title) || hasCard(body))
		return notAllowed("Leave out card numbers.");
	let due: Date | null = null;
	if (input.due_on !== "") {
		if (!isDay(input.due_on)) return notAllowed("That is not a day.");
		const end = endOfDay(deps, input.due_on);
		if (end === undefined) return notAllowed("Set the time zone first.");
		due = end;
	}
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const made = await tx
			.insert(tasks)
			.values({
				id: input.form_id,
				kind: input.kind,
				title,
				body: body === "" ? null : body,
				dueAt: due,
				createdAt: now,
				updatedAt: now,
			})
			.onConflictDoNothing({ target: tasks.id })
			.returning({ id: tasks.id });
		if (made.length === 0) return already("added");
		await recordAudit(tx, {
			actor_type: "owner",
			action: "task_created",
			entity_type: "task",
			entity_id: input.form_id,
			data: { kind: input.kind },
			at: now,
		});
		return { ok: true, value: { task_id: input.form_id } };
	});
}
