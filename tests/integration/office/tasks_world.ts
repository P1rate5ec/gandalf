import { and, asc, eq, inArray, like } from "drizzle-orm";
import {
	calls,
	contacts,
	followUpTaskKeys,
	inboundMessages,
	ownerAlerts,
	tasks,
} from "../../../src/db/schema.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { raiseFollowUpTask } from "../../../src/services/follow_ups/owner_tasks.js";
import { raiseUrgent } from "../../../src/services/urgent.js";
import {
	completedJob,
	contactWith,
	HOUR,
	MINUTE,
	on,
	reviewWorld,
	text,
	type World,
} from "../follow_ups/support.js";

/*
 * F-03a: the rows the owner acts on from the page. An emergency (task, alert, call), a held
 * STOP (the engine's own task over a real inbound message), and the tasks the engine raises
 * under its keys. Fictitious names and numbers.
 */

export const HOLD = ["opt_out_uncertain", "opt_out_unattributed"] as const;

/** A call, with a contact on it when a name is given. */
export async function addCallOf(
	deps: ServiceDeps,
	over: { name?: string; phone?: string } = {},
): Promise<{ call_id: string; contact_id: string | null }> {
	let contact_id: string | null = null;
	if (over.name !== undefined) {
		const [row] = await deps.db
			.insert(contacts)
			.values({
				fullName: over.name,
				phoneE164: over.phone ?? null,
				phoneOwnership: over.phone === undefined ? null : "caller_id",
			})
			.returning({ id: contacts.id });
		contact_id = row?.id ?? null;
	}
	const call_id = deps.ids.uuid();
	await deps.db.insert(calls).values({
		id: call_id,
		direction: "inbound",
		provider: "simulated",
		providerCallId: `p-${call_id}`,
		fromE164: over.phone ?? null,
		contactId: contact_id,
		startedAt: deps.clock.now(),
		endedAt: deps.clock.now(),
	});
	return { call_id, contact_id };
}

/** An emergency as the kernel records it: the urgent task, the call's mark and one alert. */
export async function urgentCall(
	deps: ServiceDeps,
	over: { name?: string; phone?: string; body?: string } = {},
): Promise<{ call_id: string; task_id: string; alert_id: string }> {
	const { call_id } = await addCallOf(deps, over);
	const { task_id } = await raiseUrgent(deps, call_id, {
		body: over.body ?? "Water coming through the ceiling.",
	});
	const [alert] = await deps.db
		.select({ id: ownerAlerts.id })
		.from(ownerAlerts)
		.where(eq(ownerAlerts.callId, call_id));
	if (alert === undefined) throw new Error("no alert");
	return { call_id, task_id, alert_id: alert.id };
}

/** A task the engine raises under its key, as its port does. */
export async function engineTask(
	deps: ServiceDeps,
	input: {
		key: string;
		reason: string;
		title?: string;
		urgent?: boolean;
		contact_id?: string | null;
	},
): Promise<string> {
	await raiseFollowUpTask(deps, {
		dedupe_key: input.key,
		reason: input.reason,
		title: input.title ?? "A follow-up needs you",
		detail: input.reason,
		urgent: input.urgent ?? false,
		contact_id: input.contact_id ?? null,
	});
	const [row] = await deps.db
		.select({ task_id: followUpTaskKeys.taskId })
		.from(followUpTaskKeys)
		.where(eq(followUpTaskKeys.dedupeKey, input.key));
	if (row === undefined) throw new Error("no task");
	return row.task_id;
}

/** The task row as stored. */
export async function taskRow(deps: ServiceDeps, id: string) {
	const [row] = await deps.db.select().from(tasks).where(eq(tasks.id, id));
	if (row === undefined) throw new Error("no task row");
	return row;
}

/** What the form showed: the row's moment in milliseconds. */
export const seenOf = (row: { updatedAt: Date }) => row.updatedAt.getTime();

/** The open hold tasks, by the reason under their keys. */
export async function openHoldTasks(deps: ServiceDeps) {
	return deps.db
		.selectDistinct({
			id: tasks.id,
			contact_id: tasks.contactId,
			status: tasks.status,
		})
		.from(tasks)
		.innerJoin(followUpTaskKeys, eq(followUpTaskKeys.taskId, tasks.id))
		.where(
			and(
				inArray(followUpTaskKeys.reason, [...HOLD]),
				inArray(tasks.status, ["open", "in_progress"]),
			),
		)
		.orderBy(asc(tasks.id));
}

/** The task under the one key that starts so. */
export async function taskUnderKey(
	deps: ServiceDeps,
	prefix: string,
): Promise<string | undefined> {
	const [row] = await deps.db
		.select({ task_id: followUpTaskKeys.taskId })
		.from(followUpTaskKeys)
		.where(like(followUpTaskKeys.dedupeKey, `${prefix}%`));
	return row?.task_id;
}

export interface Held {
	readonly w: World;
	readonly contact: { id: string; phone: string };
	readonly task_id: string;
	readonly message_id: string;
}

/**
 * The world of runner.test.ts "an uncertain STOP holds the contact and raises one owner
 * task, never a send", with the message written before the job was done: a message after it
 * is also a reply, which ends the review on its own, so nothing would show the hold lifted. A
 * review is due, the engine held the contact and raised its task, and a minute has gone by (an
 * owner's answer in the very millisecond of the message is not counted by the engine).
 */
export async function heldWorld(body: string): Promise<Held> {
	const w = await reviewWorld();
	const contact = await contactWith(w);
	const message = await text(w, contact.phone, body);
	w.advance(1000);
	await completedJob(w, contact.id);
	w.advance(2 * HOUR);
	await on(w, 3);
	await w.run();
	const [task] = await openHoldTasks(w.deps);
	if (task === undefined) throw new Error("the engine raised no hold task");
	w.advance(MINUTE);
	return { w, contact, task_id: task.id, message_id: message.message_id };
}

export async function messageRow(deps: ServiceDeps, id: string) {
	const [row] = await deps.db
		.select()
		.from(inboundMessages)
		.where(eq(inboundMessages.id, id));
	return row;
}
