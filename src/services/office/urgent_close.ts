import { and, asc, eq, inArray, isNull, like, or } from "drizzle-orm";
import {
	calls,
	contacts,
	followUpOwnerEvents,
	followUpTaskKeys,
	ownerAlerts,
	tasks,
} from "../../db/schema.js";
import { canTransitionTask } from "../../domain/lead/machines.js";
import type { TaskStatus } from "../../domain/shared/enums.js";
import { recordAudit } from "../audit.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	lockCall,
	type ServiceDeps,
	type Tx,
} from "../deps.js";
import {
	type ActResult,
	already,
	isOpenTask,
	isStale,
	NOT_FOUND,
	OPEN_TASK,
	STALE,
} from "./act_common.js";

/*
 * Closing an emergency on its second page (F-03a, Task 3). One emergency may stand as several
 * records: the urgent task, its alert (an alert always has a task and a call), the follow-up
 * engine's own urgent task under claim:owner_alert:subject:<call id> with no call on its row, and
 * the engine's owner_acknowledged event. Urgent means an open urgent task, or an alert not
 * acknowledged whose task is closed. The yes acknowledges every waiting alert of that task or
 * call, records the engine's acknowledgement once, and closes the task and the engine's urgent
 * task of the same call, in one transaction. Nothing here is called by the owner's agent, which
 * keeps its own acts (src/services/owner).
 */

export type UrgentRef = {
	readonly kind: "task" | "alert";
	readonly id: string;
};

export interface UrgentItem {
	readonly ref: UrgentRef;
	/** The moment of the row the ref names, in milliseconds. */
	readonly seen_ms: number;
	readonly call_id: string | null;
	readonly task_open: boolean;
	readonly title: string;
	readonly body: string | null;
	readonly alerts_waiting: number;
	readonly created_at: Date;
	readonly contact_name: string | null;
	readonly phone: string | null;
}

/** The key the engine raises a skipped emergency alert under, with the call's id at its end. */
export const ALERT_KEY_PREFIX = "claim:owner_alert:subject:";
const LIST_LIMIT = 50;
const OWNER = "owner";

type TaskRecord = typeof tasks.$inferSelect;
type AlertRecord = typeof ownerAlerts.$inferSelect;

const isOpenUrgent = (task: TaskRecord): boolean =>
	task.kind === "urgent" && isOpenTask(task.status);

/** The call named at the end of the engine's key of this task, when that call exists. */
async function callOfKey(db: DbOrTx, task_id: string): Promise<string | null> {
	const keys = await db
		.select({ key: followUpTaskKeys.dedupeKey })
		.from(followUpTaskKeys)
		.where(
			and(
				eq(followUpTaskKeys.taskId, task_id),
				like(followUpTaskKeys.dedupeKey, `${ALERT_KEY_PREFIX}%`),
			),
		)
		.orderBy(asc(followUpTaskKeys.dedupeKey));
	for (const { key } of keys) {
		const id = key.slice(ALERT_KEY_PREFIX.length);
		if (!isUuid(id)) continue;
		const [call] = await db
			.select({ id: calls.id })
			.from(calls)
			.where(eq(calls.id, id));
		if (call !== undefined) return call.id;
	}
	return null;
}

/** The task's call: its own, else its first alert's, else the one its key names. */
async function callOfTask(
	db: DbOrTx,
	task: TaskRecord,
): Promise<string | null> {
	if (task.callId !== null) return task.callId;
	const [alert] = await db
		.select({ call_id: ownerAlerts.callId })
		.from(ownerAlerts)
		.where(eq(ownerAlerts.taskId, task.id))
		.orderBy(asc(ownerAlerts.createdAt), asc(ownerAlerts.id))
		.limit(1);
	return alert?.call_id ?? (await callOfKey(db, task.id));
}

/** The alerts of this task or this call that still wait for an acknowledgement. */
function waitingOf(task_id: string, call_id: string | null) {
	return and(
		isNull(ownerAlerts.acknowledgedAt),
		call_id === null
			? eq(ownerAlerts.taskId, task_id)
			: or(eq(ownerAlerts.taskId, task_id), eq(ownerAlerts.callId, call_id)),
	);
}

async function whoOf(
	db: DbOrTx,
	task: TaskRecord,
	call_id: string | null,
): Promise<{ contact_name: string | null; phone: string | null }> {
	const [call] =
		call_id === null
			? []
			: await db
					.select({ contact_id: calls.contactId, phone: calls.fromE164 })
					.from(calls)
					.where(eq(calls.id, call_id));
	const contact_id = task.contactId ?? call?.contact_id ?? null;
	const [contact] =
		contact_id === null
			? []
			: await db
					.select({
						name: contacts.fullName,
						phone: contacts.phoneE164,
						deleted: contacts.deletedAt,
					})
					.from(contacts)
					.where(eq(contacts.id, contact_id));
	const known = contact !== undefined && contact.deleted === null;
	return {
		contact_name: known ? contact.name : null,
		phone: call?.phone ?? (known ? contact.phone : null),
	};
}

async function itemOf(
	db: DbOrTx,
	ref: UrgentRef,
	task: TaskRecord,
	alert: AlertRecord | undefined,
): Promise<UrgentItem> {
	const call_id = alert?.callId ?? (await callOfTask(db, task));
	const waiting = await db
		.select({ id: ownerAlerts.id })
		.from(ownerAlerts)
		.where(waitingOf(task.id, call_id));
	return {
		ref,
		seen_ms: (alert ?? task).updatedAt.getTime(),
		call_id,
		task_open: isOpenUrgent(task),
		title: task.title,
		body: task.body,
		alerts_waiting: waiting.length,
		created_at: (alert ?? task).createdAt,
		...(await whoOf(db, task, call_id)),
	};
}

async function taskById(db: DbOrTx, id: string) {
	const [task] = await db.select().from(tasks).where(eq(tasks.id, id));
	return task;
}

/** The second page's facts; undefined when the ref names nothing urgent. */
export async function getUrgent(
	deps: ServiceDeps,
	ref: UrgentRef,
): Promise<UrgentItem | undefined> {
	if (!isUuid(ref.id)) return undefined;
	const { db } = deps;
	if (ref.kind === "task") {
		const task = await taskById(db, ref.id);
		return task === undefined || !isOpenUrgent(task)
			? undefined
			: itemOf(db, ref, task, undefined);
	}
	if (ref.kind !== "alert") return undefined;
	const [alert] = await db
		.select()
		.from(ownerAlerts)
		.where(eq(ownerAlerts.id, ref.id));
	if (alert === undefined || alert.acknowledgedAt !== null) return undefined;
	const task = await taskById(db, alert.taskId);
	return task === undefined ? undefined : itemOf(db, ref, task, alert);
}

/**
 * What is urgent, for Home: open urgent tasks, then alerts still waiting whose task is closed;
 * each oldest first, 50 at most.
 */
export async function listUrgent(deps: ServiceDeps): Promise<UrgentItem[]> {
	const { db } = deps;
	const open = await db
		.select()
		.from(tasks)
		.where(and(eq(tasks.kind, "urgent"), inArray(tasks.status, [...OPEN_TASK])))
		.orderBy(asc(tasks.createdAt), asc(tasks.id))
		.limit(LIST_LIMIT);
	const out: UrgentItem[] = [];
	for (const task of open)
		out.push(await itemOf(db, { kind: "task", id: task.id }, task, undefined));
	if (out.length >= LIST_LIMIT) return out;
	const alerts = await db
		.select({ alert: ownerAlerts, task: tasks })
		.from(ownerAlerts)
		.innerJoin(tasks, eq(tasks.id, ownerAlerts.taskId))
		.where(isNull(ownerAlerts.acknowledgedAt))
		.orderBy(asc(ownerAlerts.createdAt), asc(ownerAlerts.id));
	for (const { alert, task } of alerts) {
		if (isOpenUrgent(task)) continue;
		if (out.length >= LIST_LIMIT) break;
		out.push(await itemOf(db, { kind: "alert", id: alert.id }, task, alert));
	}
	return out;
}

/** The task, alert and call a ref names, read before anything is locked. */
async function resolve(
	db: DbOrTx,
	ref: UrgentRef,
): Promise<{ task_id: string; call_id: string | null } | undefined> {
	if (ref.kind === "task") {
		const task = await taskById(db, ref.id);
		if (task === undefined || task.kind !== "urgent") return undefined;
		return { task_id: task.id, call_id: await callOfTask(db, task) };
	}
	if (ref.kind !== "alert") return undefined;
	const [alert] = await db
		.select({ task_id: ownerAlerts.taskId, call_id: ownerAlerts.callId })
		.from(ownerAlerts)
		.where(eq(ownerAlerts.id, ref.id));
	return alert;
}

async function completeTask(
	tx: Tx,
	task: TaskRecord,
	now: Date,
): Promise<void> {
	if (!canTransitionTask(task.status as TaskStatus, "done", "owner")) return;
	await tx
		.update(tasks)
		.set({ status: "done", updatedAt: now })
		.where(eq(tasks.id, task.id));
	await recordAudit(tx, {
		actor_type: "owner",
		action: "task_completed",
		entity_type: "task",
		entity_id: task.id,
		call_id: task.callId,
		data: { kind: task.kind },
		at: now,
	});
}

/**
 * The yes of the second page. In order, under locks taken call, task, alerts: the status (nothing
 * open and nothing waiting is "already closed"), the moment of the row the ref names, then every
 * waiting alert acknowledged, the engine's acknowledgement once per call, the task done, and the
 * engine's own urgent task of the same call done. Other urgent tasks stay open.
 */
export async function closeUrgent(
	deps: ServiceDeps,
	input: { ref: UrgentRef; seen_ms: number },
): Promise<ActResult<{ call_id: string | null }>> {
	const { ref } = input;
	if (!isUuid(ref.id) || (ref.kind !== "task" && ref.kind !== "alert"))
		return NOT_FOUND;
	const found = await resolve(deps.db, ref);
	if (found === undefined) return NOT_FOUND;
	const { call_id } = found;
	return inTransaction(deps, async (tx) => {
		if (call_id !== null) await lockCall(tx, call_id);
		const [task] = await tx
			.select()
			.from(tasks)
			.where(eq(tasks.id, found.task_id))
			.for("update");
		if (task === undefined) return NOT_FOUND;
		const alerts = await tx
			.select()
			.from(ownerAlerts)
			.where(
				call_id === null
					? eq(ownerAlerts.taskId, task.id)
					: or(
							eq(ownerAlerts.taskId, task.id),
							eq(ownerAlerts.callId, call_id),
						),
			)
			.orderBy(asc(ownerAlerts.id))
			.for("update");
		const named =
			ref.kind === "alert" ? alerts.find((a) => a.id === ref.id) : task;
		if (named === undefined) return NOT_FOUND;
		const waiting = alerts.filter((a) => a.acknowledgedAt === null);
		if (!isOpenUrgent(task) && waiting.length === 0) return already("closed");
		if (isStale(named, input.seen_ms)) return STALE;

		const now = deps.clock.now();
		for (const alert of waiting) {
			await tx
				.update(ownerAlerts)
				.set({ acknowledgedAt: now, acknowledgedBy: OWNER, updatedAt: now })
				.where(
					and(eq(ownerAlerts.id, alert.id), isNull(ownerAlerts.acknowledgedAt)),
				);
			await recordAudit(tx, {
				actor_type: "owner",
				action: "owner_alert_acknowledged",
				entity_type: "owner_alert",
				entity_id: alert.id,
				call_id: alert.callId,
				at: now,
			});
		}
		if (call_id !== null) {
			const [known] = await tx
				.select({ id: followUpOwnerEvents.id })
				.from(followUpOwnerEvents)
				.where(
					and(
						eq(followUpOwnerEvents.kind, "owner_acknowledged"),
						eq(followUpOwnerEvents.sourceId, call_id),
					),
				)
				.limit(1);
			if (known === undefined) {
				await tx.insert(followUpOwnerEvents).values({
					id: deps.ids.uuid(),
					kind: "owner_acknowledged",
					sourceId: call_id,
					at: now,
					recordedBy: OWNER,
				});
				await recordAudit(tx, {
					actor_type: "owner",
					action: "urgent_call_acknowledged",
					entity_type: "call",
					entity_id: call_id,
					call_id,
					at: now,
				});
			}
		}
		if (isOpenUrgent(task)) await completeTask(tx, task, now);
		if (call_id !== null) {
			const engines = await tx
				.select({ task: tasks })
				.from(tasks)
				.innerJoin(followUpTaskKeys, eq(followUpTaskKeys.taskId, tasks.id))
				.where(
					and(
						eq(followUpTaskKeys.dedupeKey, `${ALERT_KEY_PREFIX}${call_id}`),
						eq(tasks.kind, "urgent"),
						inArray(tasks.status, [...OPEN_TASK]),
					),
				)
				.orderBy(asc(tasks.id))
				.for("update", { of: tasks });
			for (const { task: other } of engines)
				if (other.id !== task.id) await completeTask(tx, other, now);
		}
		return { ok: true, value: { call_id } };
	});
}
