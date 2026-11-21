import { and, eq, inArray } from "drizzle-orm";
import { tasks } from "../db/schema.js";
import type { Actor } from "../domain/lead/index.js";
import type { TaskKind, TaskStatus } from "../domain/shared/enums.js";
import { recordAudit } from "./audit.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";

/**
 * Owner tasks for a call. Split out of intake.ts (which re-exports these) so that the
 * lead-status service can open a task without an import cycle.
 */

export const PRIORITY_NORMAL = 0;
export const PRIORITY_HIGH = 2;

/** The longest task title or body kept (clipText). */
export const MAX_TEXT = 2000;

/** Trims and clips free text; blank becomes undefined (not provided). */
export const clipText = (value: string | undefined): string | undefined =>
	value === undefined
		? undefined
		: value.trim().slice(0, MAX_TEXT) || undefined;

export interface TaskInput {
	kind: TaskKind;
	title: string;
	body?: string;
	priority?: number;
	due_at?: Date;
	lead_id?: string;
	contact_id?: string;
	/**
	 * "kind" (default): one per call and kind; "kind_and_title": one per call, kind and title;
	 * "open_kind_and_title": one OPEN task per call, kind and title (a closed one is left as it is
	 * and a new one is written: review T3-6); "none": always new.
	 */
	match?: "kind" | "kind_and_title" | "open_kind_and_title" | "none";
	actor?: Actor;
}

/** The statuses of a task the owner has not closed (review T3-6). */
export const OPEN_TASK_STATUSES: readonly TaskStatus[] = Object.freeze<
	TaskStatus[]
>(["open", "in_progress"]);

/** One task per (call, kind) unless told otherwise; a repeat updates title, body and priority. */
export async function upsertTaskForCall(
	deps: ServiceDeps,
	call_id: string | null,
	input: TaskInput,
): Promise<{ task_id: string; created: boolean }> {
	const now = deps.clock.now();
	const match = input.match ?? "kind";
	return inTransaction(deps, async (tx, txDeps) => {
		const call = call_id === null ? null : await lockCall(tx, call_id);
		const title = input.title.slice(0, 300);
		const body = clipText(input.body);
		let existing: { id: string } | undefined;
		if (call_id !== null && match !== "none") {
			const conditions = [
				eq(tasks.callId, call_id),
				eq(tasks.kind, input.kind),
			];
			if (match !== "kind") conditions.push(eq(tasks.title, title));
			if (match === "open_kind_and_title")
				conditions.push(inArray(tasks.status, [...OPEN_TASK_STATUSES]));
			[existing] = await tx
				.select({ id: tasks.id })
				.from(tasks)
				.where(and(...conditions));
		}
		const contactId = input.contact_id ?? call?.contact_id ?? null;
		if (existing !== undefined) {
			await tx
				.update(tasks)
				.set({
					title,
					...(body !== undefined ? { body } : {}),
					...(input.priority !== undefined ? { priority: input.priority } : {}),
					...(input.due_at !== undefined ? { dueAt: input.due_at } : {}),
					...(input.lead_id !== undefined ? { leadId: input.lead_id } : {}),
					...(contactId !== null ? { contactId } : {}),
					updatedAt: now,
				})
				.where(eq(tasks.id, existing.id));
			return { task_id: existing.id, created: false };
		}
		const task_id = txDeps.ids.uuid();
		await tx.insert(tasks).values({
			id: task_id,
			kind: input.kind,
			title,
			body: body ?? null,
			priority: input.priority ?? PRIORITY_NORMAL,
			dueAt: input.due_at ?? null,
			callId: call_id,
			contactId,
			leadId: input.lead_id ?? null,
			createdAt: now,
			updatedAt: now,
		});
		await recordAudit(tx, {
			actor_type: input.actor ?? "receptionist",
			action: "task_created",
			entity_type: "task",
			entity_id: task_id,
			call_id,
			data: { kind: input.kind },
			at: now,
		});
		return { task_id, created: true };
	});
}

/**
 * Wave 3 task 3b: true only when `task_id` is a string naming a task row of this call. A tier-3
 * tool's claimed `task_id` is kept by the registry only on this answer; anything else (another
 * call's task, an unknown id, a word, a number) is not. With `kinds` (review T3-5), the task must
 * also be of one of those kinds and still open (`OPEN_TASK_STATUSES`): the call's urgent or
 * callback task, or a task the owner closed, is not the request's.
 */
export async function isTaskOfCall(
	deps: ServiceDeps,
	call_id: string,
	task_id: unknown,
	kinds?: readonly TaskKind[],
): Promise<boolean> {
	if (typeof task_id !== "string" || !isUuid(task_id) || !isUuid(call_id))
		return false;
	if (kinds?.length === 0) return false;
	const conditions = [eq(tasks.id, task_id), eq(tasks.callId, call_id)];
	if (kinds !== undefined)
		conditions.push(
			inArray(tasks.kind, [...kinds]),
			inArray(tasks.status, [...OPEN_TASK_STATUSES]),
		);
	const [row] = await deps.db
		.select({ id: tasks.id })
		.from(tasks)
		.where(and(...conditions));
	return row !== undefined;
}
