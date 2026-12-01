import { and, eq, inArray } from "drizzle-orm";
import { tasks } from "../db/schema.js";
import type { Actor } from "../domain/lead/index.js";
import type { TaskKind } from "../domain/shared/enums.js";
import { recordAudit } from "./audit.js";
import { inTransaction, lockCall, type ServiceDeps } from "./deps.js";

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
	/** "kind" (default): one per call and kind; "kind_and_title": one per call, kind and title; "none": always new. */
	match?: "kind" | "kind_and_title" | "none";
	/**
	 * F-7 S-6: match only an `open` or `in_progress` task. A task the owner closed (done,
	 * cancelled) is left untouched and a new one is created (tasks have no reopen).
	 */
	match_active_only?: boolean;
	actor?: Actor;
}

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
			if (match === "kind_and_title") conditions.push(eq(tasks.title, title));
			if (input.match_active_only === true)
				conditions.push(inArray(tasks.status, ["open", "in_progress"]));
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
