import { and, asc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import {
	contacts,
	followUpTaskKeys,
	inboundMessages,
	messageOptOuts,
	tasks,
} from "../../db/schema.js";
import { UNATTRIBUTED_EVENT_KEY_PREFIX } from "../../domain/automations/engine/claim_contract.js";
import { normaliseAddress } from "../../domain/automations/engine/claim_normalise.js";
import { recordAudit } from "../audit.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	type ServiceDeps,
} from "../deps.js";
import {
	clearUncertainStop,
	consoleOptOut,
} from "../follow_ups/owner_consent.js";
import {
	type ActResult,
	already,
	isOpenTask,
	isStale,
	NOT_FOUND,
	notAllowed,
	STALE,
} from "./act_common.js";
import { HOLD_REASONS } from "./task_acts.js";

/*
 * A held STOP, settled from its own page (F-03a, Task 4; FL-106). Done on the engine's hold task
 * comes back on the next pass while the message stands, so the hold has two answers instead: "It
 * was not a stop" (one uncertain message, cleared by its id: clearUncertainStop) and "Stop
 * messages to them" (the contact's address opted out: consoleOptOut). A message stands, as the
 * engine reads it (src/services/follow_ups/facts.ts, stops.ts), while it is an uncertain STOP, or a
 * STOP whose address cannot be read, that the owner has not cleared by its id and that no later
 * opt-in (or, for an uncertain one, no later opt-out) of its address has overtaken. When the last
 * standing message of a task is settled, that task and every other open hold task about the same
 * person or the same message are done in the same transaction. A definite STOP whose sender
 * cannot be read is shown and is not lifted here (Q-66, another lane; FL-123).
 */

export interface HoldMessage {
	readonly id: string;
	readonly body: string;
	readonly from: string;
	readonly channel: "sms" | "email";
	readonly received_at: Date;
	readonly can_clear: boolean;
}

export interface Hold {
	readonly task_id: string;
	readonly seen_ms: number;
	readonly contact_id: string | null;
	readonly contact_name: string | null;
	readonly messages: readonly HoldMessage[];
	readonly can_stop: readonly ("sms" | "email")[];
}

export const KEPT_STOP =
	"This was a stop. Its sender cannot be read, so it stays.";
const OVERTAKEN = "A STOP came after it, so it stays.";

/** Keys that end with the one message the engine or the inbox held for. */
const MESSAGE_KEY_PREFIXES = [
	UNATTRIBUTED_EVENT_KEY_PREFIX,
	"inbound:unreadable:",
] as const;
const CHANNELS = ["sms", "email"] as const;
const DEFINITE = ["stop_keyword", "owner_console_opt_out"] as const;

type TaskRecord = typeof tasks.$inferSelect;
type MessageRecord = typeof inboundMessages.$inferSelect;
type ContactRecord = typeof contacts.$inferSelect;

type MessageState = "standing" | "cleared" | "opted_in" | "overtaken";

const isHeldKind = (m: MessageRecord): boolean =>
	m.classification === "stop_uncertain" ||
	(m.classification === "stop" && m.fromNormal === null);

function messageIdOf(key: string): string | undefined {
	for (const prefix of MESSAGE_KEY_PREFIXES)
		if (key.startsWith(prefix)) {
			const id = key.slice(prefix.length);
			return isUuid(id) ? id : undefined;
		}
	return undefined;
}

function addressesOf(contact: ContactRecord): string[] {
	const out: string[] = [];
	for (const [channel, raw] of [
		["sms", contact.phoneE164],
		["email", contact.email],
	] as const) {
		const normal = normaliseAddress(channel, raw);
		if (normal.ok) out.push(normal.address);
	}
	return out;
}

/** What the page and the answers know of one task: whether it is a hold, and about whom. */
interface HoldFacts {
	readonly task: TaskRecord;
	readonly reason: string;
	/** Messages named by the task's keys; empty for a hold about a person. */
	readonly message_ids: readonly string[];
	/** Undefined: no contact on the task. */
	readonly contact: ContactRecord | undefined;
	readonly erased: boolean;
}

async function factsOf(
	db: DbOrTx,
	task: TaskRecord,
): Promise<HoldFacts | undefined> {
	const keys = await db
		.select({
			key: followUpTaskKeys.dedupeKey,
			reason: followUpTaskKeys.reason,
		})
		.from(followUpTaskKeys)
		.where(
			and(
				eq(followUpTaskKeys.taskId, task.id),
				inArray(followUpTaskKeys.reason, [...HOLD_REASONS]),
			),
		)
		.orderBy(asc(followUpTaskKeys.dedupeKey));
	const [first] = keys;
	if (first === undefined) return undefined;
	const message_ids = [
		...new Set(
			keys.map(({ key }) => messageIdOf(key)).filter((id) => id !== undefined),
		),
	];
	const [contact] =
		task.contactId === null
			? []
			: await db.select().from(contacts).where(eq(contacts.id, task.contactId));
	return {
		task,
		reason: first.reason,
		message_ids,
		contact,
		erased: task.contactId !== null && (contact?.deletedAt ?? null) !== null,
	};
}

/** The messages a hold is about, whatever became of them since. */
async function messagesOf(
	db: DbOrTx,
	facts: HoldFacts,
): Promise<MessageRecord[]> {
	const { contact } = facts;
	let where: ReturnType<typeof and>;
	if (facts.message_ids.length > 0)
		where = inArray(inboundMessages.id, [...facts.message_ids]);
	else if (contact !== undefined) {
		const addresses = addressesOf(contact);
		where = or(
			eq(inboundMessages.contactId, contact.id),
			addresses.length === 0
				? undefined
				: inArray(inboundMessages.fromNormal, addresses),
		);
	} else
		where = and(
			isNull(inboundMessages.contactId),
			isNotNull(inboundMessages.fromNormal),
		);
	const rows = await db
		.select()
		.from(inboundMessages)
		.where(
			and(
				where,
				inArray(inboundMessages.classification, ["stop", "stop_uncertain"]),
			),
		)
		.orderBy(asc(inboundMessages.receivedAt), asc(inboundMessages.id));
	return rows.filter(isHeldKind);
}

/** Each message's state: standing, cleared by the owner, lifted by an opt-in, overtaken by a STOP. */
async function statesOf(
	db: DbOrTx,
	messages: readonly MessageRecord[],
): Promise<Map<string, MessageState>> {
	const states = new Map<string, MessageState>();
	if (messages.length === 0) return states;
	const cleared = new Set(
		(
			await db
				.select({ id: messageOptOuts.clearsEventId })
				.from(messageOptOuts)
				.where(
					and(
						eq(messageOptOuts.kind, "owner_cleared_opt_out"),
						inArray(
							messageOptOuts.clearsEventId,
							messages.map((m) => m.id),
						),
					),
				)
		).map((row) => row.id),
	);
	const addresses = [
		...new Set(
			messages.flatMap((m) => (m.fromNormal === null ? [] : [m.fromNormal])),
		),
	];
	const people = [
		...new Set(
			messages.flatMap((m) => (m.contactId === null ? [] : [m.contactId])),
		),
	];
	const later =
		addresses.length === 0 && people.length === 0
			? []
			: await db
					.select()
					.from(messageOptOuts)
					.where(
						and(
							inArray(messageOptOuts.kind, ["opt_in", ...DEFINITE]),
							or(
								addresses.length === 0
									? undefined
									: inArray(messageOptOuts.address, addresses),
								people.length === 0
									? undefined
									: inArray(messageOptOuts.contactId, people),
							),
						),
					);
	for (const m of messages) {
		if (cleared.has(m.id)) {
			states.set(m.id, "cleared");
			continue;
		}
		// An address that cannot be read is lifted only by the owner's clearing (contract C3 (c)).
		if (m.fromNormal === null) {
			states.set(m.id, "standing");
			continue;
		}
		const after = later.filter((e) => e.at.getTime() > m.receivedAt.getTime());
		if (after.some((e) => e.kind === "opt_in" && e.address === m.fromNormal))
			states.set(m.id, "opted_in");
		else if (
			after.some(
				(e) =>
					e.kind !== "opt_in" &&
					(e.address === m.fromNormal ||
						(m.contactId !== null && e.contactId === m.contactId)),
			)
		)
			states.set(m.id, "overtaken");
		else states.set(m.id, "standing");
	}
	return states;
}

async function standingOf(
	db: DbOrTx,
	facts: HoldFacts,
): Promise<MessageRecord[]> {
	const messages = await messagesOf(db, facts);
	const states = await statesOf(db, messages);
	return messages.filter((m) => states.get(m.id) === "standing");
}

const canStop = (contact: ContactRecord | undefined): ("sms" | "email")[] =>
	contact === undefined || contact.deletedAt !== null
		? []
		: CHANNELS.filter(
				(channel) =>
					normaliseAddress(
						channel,
						channel === "sms" ? contact.phoneE164 : contact.email,
					).ok,
			);

/** The hold's page; undefined when the task is not an open hold, or its person was erased. */
export async function getHold(
	deps: ServiceDeps,
	task_id: string,
): Promise<Hold | undefined> {
	if (!isUuid(task_id)) return undefined;
	const [task] = await deps.db
		.select()
		.from(tasks)
		.where(eq(tasks.id, task_id));
	if (task === undefined || !isOpenTask(task.status)) return undefined;
	const facts = await factsOf(deps.db, task);
	if (facts === undefined || facts.erased) return undefined;
	const standing = await standingOf(deps.db, facts);
	return {
		task_id: task.id,
		seen_ms: task.updatedAt.getTime(),
		contact_id: facts.contact?.id ?? null,
		contact_name: facts.contact?.fullName ?? null,
		messages: standing.map((m) => ({
			id: m.id,
			body: m.body,
			from: m.fromAddress,
			channel: m.channel === "email" ? "email" : "sms",
			received_at: m.receivedAt,
			can_clear: m.classification === "stop_uncertain",
		})),
		can_stop: canStop(facts.contact),
	};
}

/**
 * The open hold tasks one settlement may close, locked in id order: this one, every other of the
 * same person, every other about one of these messages.
 */
async function lockRelated(
	db: DbOrTx,
	task: TaskRecord,
	message_ids: readonly string[],
): Promise<TaskRecord[]> {
	const keys = message_ids.flatMap((id) =>
		MESSAGE_KEY_PREFIXES.map((prefix) => `${prefix}${id}`),
	);
	const byKey =
		keys.length === 0
			? []
			: await db
					.select({ id: followUpTaskKeys.taskId })
					.from(followUpTaskKeys)
					.where(inArray(followUpTaskKeys.dedupeKey, keys));
	const byPerson =
		task.contactId === null
			? []
			: await db
					.select({ id: followUpTaskKeys.taskId })
					.from(followUpTaskKeys)
					.innerJoin(tasks, eq(tasks.id, followUpTaskKeys.taskId))
					.where(
						and(
							eq(tasks.contactId, task.contactId),
							inArray(followUpTaskKeys.reason, [...HOLD_REASONS]),
						),
					);
	const ids = [
		...new Set([
			task.id,
			...byKey.map((r) => r.id),
			...byPerson.map((r) => r.id),
		]),
	];
	return db
		.select()
		.from(tasks)
		.where(inArray(tasks.id, ids))
		.orderBy(asc(tasks.id))
		.for("update");
}

/** Every locked open hold task with no standing message left is done. */
async function settle(
	deps: ServiceDeps,
	locked: readonly TaskRecord[],
): Promise<number> {
	const now = deps.clock.now();
	let closed = 0;
	for (const task of locked) {
		if (!isOpenTask(task.status)) continue;
		const facts = await factsOf(deps.db, task);
		if (facts === undefined) continue;
		if ((await standingOf(deps.db, facts)).length > 0) continue;
		await deps.db
			.update(tasks)
			.set({ status: "done", updatedAt: now })
			.where(eq(tasks.id, task.id));
		await recordAudit(deps.db, {
			actor_type: "owner",
			action: "task_completed",
			entity_type: "task",
			entity_id: task.id,
			call_id: task.callId,
			data: { kind: task.kind, reason: facts.reason },
			at: now,
		});
		closed++;
	}
	return closed;
}

/** The task, locked with the others it may close, and what it holds for; undefined: not an open-able hold. */
async function lockHold(
	deps: ServiceDeps,
	task_id: string,
	message_ids: readonly string[],
): Promise<
	{ readonly locked: TaskRecord[]; readonly facts: HoldFacts } | undefined
> {
	const { db } = deps;
	const [seen] = await db.select().from(tasks).where(eq(tasks.id, task_id));
	if (seen === undefined) return undefined;
	const locked = await lockRelated(db, seen, message_ids);
	const task = locked.find((t) => t.id === task_id);
	if (task === undefined) return undefined;
	const facts = await factsOf(db, task);
	if (facts === undefined || facts.erased) return undefined;
	return { locked, facts };
}

/**
 * "It was not a stop": the owner clears one uncertain message of this hold by its id. A message
 * that is not this hold's is not found; a second click says it is already cleared.
 */
export async function clearHoldMessage(
	deps: ServiceDeps,
	input: { task_id: string; seen_ms: number; message_id: string },
): Promise<ActResult<{ closed: number }>> {
	if (!isUuid(input.task_id) || !isUuid(input.message_id)) return NOT_FOUND;
	return inTransaction(deps, async (tx, txDeps) => {
		const held = await lockHold(txDeps, input.task_id, [input.message_id]);
		if (held === undefined) return NOT_FOUND;
		const { task } = held.facts;
		const [message] = await tx
			.select()
			.from(inboundMessages)
			.where(eq(inboundMessages.id, input.message_id))
			.for("update");
		if (message === undefined) return NOT_FOUND;
		const own = await messagesOf(tx, held.facts);
		if (!own.some((m) => m.id === message.id)) return NOT_FOUND;
		const state = (await statesOf(tx, [message])).get(message.id);
		if (!isOpenTask(task.status))
			return already(state === "cleared" ? "cleared" : task.status);
		if (state === "cleared" || state === "opted_in") return already("cleared");
		if (isStale(task, input.seen_ms)) return STALE;
		if (message.classification !== "stop_uncertain")
			return notAllowed(KEPT_STOP);
		if (state === "overtaken") return notAllowed(OVERTAKEN);
		const done = await clearUncertainStop(txDeps, {
			message_id: message.id,
		});
		if (!done.ok)
			return done.error.code === "not_found"
				? NOT_FOUND
				: notAllowed(done.error.message);
		return { ok: true, value: { closed: await settle(txDeps, held.locked) } };
	});
}

/**
 * "Stop messages to them": the contact's address on that channel is opted out, as the owner's
 * console does it. A hold with no person on file has nobody to stop.
 */
export async function stopMessagesTo(
	deps: ServiceDeps,
	input: { task_id: string; seen_ms: number; channel: "sms" | "email" },
): Promise<ActResult<{ closed: number }>> {
	if (!isUuid(input.task_id)) return NOT_FOUND;
	if (!(CHANNELS as readonly string[]).includes(input.channel))
		return notAllowed("Choose a text or an email.");
	return inTransaction(deps, async (_tx, txDeps) => {
		const held = await lockHold(txDeps, input.task_id, []);
		if (held === undefined) return NOT_FOUND;
		const { task, contact } = held.facts;
		if (!isOpenTask(task.status)) return already(task.status);
		if (isStale(task, input.seen_ms)) return STALE;
		if (contact === undefined)
			return notAllowed(
				"The sender is not on file, so there is no one to stop.",
			);
		if (!canStop(contact).includes(input.channel))
			return notAllowed("There is no address on file for that.");
		const done = await consoleOptOut(txDeps, {
			contact_id: contact.id,
			channel: input.channel,
		});
		if (!done.ok)
			return done.error.code === "not_found"
				? NOT_FOUND
				: notAllowed(done.error.message);
		return { ok: true, value: { closed: await settle(txDeps, held.locked) } };
	});
}
