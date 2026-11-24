import { and, eq, sql } from "drizzle-orm";
import { followUpOutbox, followUpQueue } from "../../db/schema.js";
import type {
	ClaimQueuePort,
	ClaimQueueRow,
	ClaimSenderPort,
} from "../../domain/automations/engine/claim_contract.js";
import type { Decision } from "../../domain/automations/engine/decide.js";
import { recordAudit } from "../audit.js";
import { sqlState } from "../deps.js";
import type { Addressed } from "./assemble.js";
import type { FollowUpContext } from "./context.js";
import { type Draft, draftKey, MINUTE_MS } from "./drafts.js";

/*
 * The queue (spec E-20) and the local outbox. A row is leased before anything is read for
 * it; a lease that ran out is taken again. The outbox is the only sender in this
 * repository: it writes the message to a table on this machine, marked simulated, and is
 * unique on the idempotency key, so a message is delivered there once whatever crashed.
 */

export const LEASE_MS = 5 * MINUTE_MS;
/** Wait after a failed attempt, by attempts so far. */
const BACKOFF_MS = [5 * MINUTE_MS, 30 * MINUTE_MS, 120 * MINUTE_MS] as const;
export const SIMULATED_PREFIX = "simulated-";

export type QueueRow = typeof followUpQueue.$inferSelect;

/** Queues a draft; false when its key is already there. Who and what are ids only in audit. */
export async function enqueue(
	ctx: FollowUpContext,
	d: Draft,
	to: Addressed,
	decision: Decision,
	dueAt: Date,
): Promise<boolean> {
	const { deps } = ctx;
	const id = deps.ids.uuid();
	const inserted = await deps.db
		.insert(followUpQueue)
		.values({
			id,
			triggerId: d.trigger,
			functionNumber: decision.audit.function_number,
			switchKey: decision.audit.switch_key,
			idempotencyKey: draftKey(d),
			contactRef: d.recipient.ref,
			contactId: d.recipient.id,
			sourceId: d.source_id,
			subjectId: d.subject_id,
			occurrence: d.occurrence,
			runId: d.run?.id ?? null,
			channel: to.channel,
			address: to.address,
			dueAt,
			createdAt: ctx.now,
			updatedAt: ctx.now,
		})
		.onConflictDoNothing({ target: followUpQueue.idempotencyKey })
		.returning({ id: followUpQueue.id });
	if (inserted.length === 0) return false;
	await recordAudit(deps.db, {
		actor_type: "system",
		action: "follow_up_queued",
		entity_type: "follow_up",
		entity_id: id,
		data: auditData(decision, d.trigger),
		at: ctx.now,
	});
	return true;
}

/** The engine's own audit of a decision: ids, keys and names of things only. */
export function auditData(
	decision: Decision | null,
	trigger_id: string,
): Record<string, unknown> {
	if (decision === null) return { trigger_id };
	const a = decision.audit;
	return {
		trigger_id,
		function_number: a.function_number,
		switch_key: a.switch_key,
		outcome: decision.outcome,
		idempotency_key: decision.idempotency_key,
		consent_record_id: a.consent_record_id,
		approval_id: a.approval_id,
		...("reason" in decision ? { reason: decision.reason } : {}),
		...(a.stop === null ? {} : { stop: a.stop }),
		...(a.cap === null ? {} : { cap: a.cap }),
		...(a.fact === null ? {} : { fact: a.fact }),
		...(a.missing_facts.length === 0 ? {} : { missing_facts: a.missing_facts }),
	};
}

/** Leases the next due row (an expired lease included), counting the claim in one write. */
export async function leaseNext(
	ctx: FollowUpContext,
	lease_owner: string,
	only?: readonly string[],
): Promise<QueueRow | undefined> {
	const now = ctx.now.toISOString();
	const wanted =
		only === undefined
			? sql`true`
			: only.length === 0
				? sql`false`
				: sql`trigger_id in ${[...only]}`;
	const until = new Date(ctx.now_ms + LEASE_MS).toISOString();
	const leased = await ctx.deps.db.execute(sql`
		update follow_up_queue set state = 'leased', leased_until = ${until}::timestamptz,
			lease_owner = ${lease_owner}, claims = claims + 1, updated_at = ${now}::timestamptz
		where id = (
			select id from follow_up_queue
			where ((state = 'queued' and due_at <= ${now}::timestamptz)
				or (state = 'leased' and leased_until <= ${now}::timestamptz))
				and ${wanted}
			order by (trigger_id = 'owner_alert') desc, due_at, created_at, id
			limit 1
			for update skip locked)
		returning id`);
	const id = leased.rows[0]?.id;
	if (id === undefined) return undefined;
	const [row] = await ctx.deps.db
		.select()
		.from(followUpQueue)
		.where(eq(followUpQueue.id, String(id)));
	return row;
}

export function claimRowOf(row: QueueRow): ClaimQueueRow {
	return {
		id: row.id,
		trigger_id: row.triggerId,
		idempotency_key: row.idempotencyKey,
		contact_id: row.contactRef,
		address: row.address,
		due_at: row.dueAt.toISOString(),
		attempts: row.attempts,
		claims: row.claims,
	};
}

const unleased = { leasedUntil: null, leaseOwner: null } as const;

/** Writes of one worker: each touches the row only while this worker's lease stands. */
export function queuePort(
	ctx: FollowUpContext,
	row: QueueRow,
	lease_owner: string,
	decision: Decision | null,
): ClaimQueuePort {
	const { deps } = ctx;
	const write = async (
		action: string,
		set: Partial<typeof followUpQueue.$inferInsert>,
		extra: Record<string, unknown>,
	): Promise<void> => {
		const done = await deps.db
			.update(followUpQueue)
			.set({ ...unleased, ...set, updatedAt: ctx.now })
			.where(
				and(
					eq(followUpQueue.id, row.id),
					eq(followUpQueue.state, "leased"),
					eq(followUpQueue.leaseOwner, lease_owner),
				),
			)
			.returning({ id: followUpQueue.id });
		await recordAudit(deps.db, {
			actor_type: "system",
			action: done.length === 1 ? action : "follow_up_lease_lost",
			entity_type: "follow_up",
			entity_id: row.id,
			data: { ...auditData(decision, row.triggerId), ...extra },
			at: ctx.now,
		});
	};
	return {
		markSent: (_id, sent) =>
			write(
				"follow_up_sent_simulated",
				{
					state: "sent",
					sentAt: ctx.now,
					payloadSha256: sent.payload_hash,
					closedReason: null,
				},
				{ simulated: true, payload_sha256: sent.payload_hash },
			),
		/* CLM-21: a written return to the queue is no crash, so the claim count restarts. */
		reschedule: (_id, not_before) =>
			write(
				"follow_up_rescheduled",
				{ state: "queued", dueAt: new Date(not_before), claims: 0 },
				{ not_before },
			),
		markSkipped: (_id, reason) =>
			write(
				"follow_up_skipped",
				{ state: "skipped", closedReason: reason },
				{ reason },
			),
		markFailed: (_id, error_code) => {
			const wait =
				BACKOFF_MS[Math.min(row.attempts, BACKOFF_MS.length - 1)] ?? LEASE_MS;
			return write(
				"follow_up_attempt_failed",
				{
					state: "queued",
					attempts: row.attempts + 1,
					claims: 0,
					lastErrorCode: error_code,
					dueAt: new Date(ctx.now_ms + wait),
				},
				{ error_code },
			);
		},
		markDead: (_id, reason) =>
			write(
				"follow_up_dead",
				{ state: "dead", closedReason: reason },
				{ reason },
			),
		awaitApproval: (_id, wanted) =>
			write(
				"follow_up_awaiting_approval",
				{
					state: "pending_approval",
					payloadHash: wanted.payload_hash,
					payloadSha256: wanted.payload_sha256,
				},
				{},
			),
	};
}

/**
 * The local outbox as a sender. Nothing leaves this machine: the delivery is a row in
 * follow_up_outbox with simulated = true, and the same key is never written twice.
 */
export function localOutboxSender(
	ctx: FollowUpContext,
	row: QueueRow,
): ClaimSenderPort {
	return {
		async transmit(transmission) {
			const { payload, payload_hash, idempotency_key } = transmission;
			const body = (payload.message as { body?: unknown } | null)?.body;
			if (typeof body !== "string" || body.trim() === "")
				return {
					ok: false,
					error: { code: "rejected", message: "the message has no text" },
				};
			const id = ctx.deps.ids.uuid();
			try {
				await ctx.deps.db.insert(followUpOutbox).values({
					id,
					queueId: row.id,
					triggerId: row.triggerId,
					contactId: row.contactId,
					channel: payload.to.channel,
					toAddress: payload.to.address,
					body,
					payloadHash: payload_hash,
					idempotencyKey: idempotency_key,
					simulated: true,
					deliveredAt: ctx.now,
				});
			} catch (error) {
				/* Already delivered under this key: the first delivery is the answer. */
				if (sqlState(error) !== "23505") throw error;
			}
			return {
				ok: true,
				value: { provider_message_id: `${SIMULATED_PREFIX}${id}` },
			};
		},
	};
}

/** True when the outbox already holds this key; the row is then closed as sent. */
export async function reconcileDelivered(
	ctx: FollowUpContext,
	row: QueueRow,
	lease_owner: string,
): Promise<boolean> {
	const [delivered] = await ctx.deps.db
		.select({
			hash: followUpOutbox.payloadHash,
			at: followUpOutbox.deliveredAt,
		})
		.from(followUpOutbox)
		.where(eq(followUpOutbox.idempotencyKey, row.idempotencyKey));
	if (delivered === undefined) return false;
	await ctx.deps.db
		.update(followUpQueue)
		.set({
			...unleased,
			state: "sent",
			sentAt: delivered.at,
			payloadSha256: delivered.hash,
			updatedAt: ctx.now,
		})
		.where(
			and(
				eq(followUpQueue.id, row.id),
				eq(followUpQueue.leaseOwner, lease_owner),
			),
		);
	await recordAudit(ctx.deps.db, {
		actor_type: "system",
		action: "follow_up_reconciled",
		entity_type: "follow_up",
		entity_id: row.id,
		data: { trigger_id: row.triggerId, simulated: true },
		at: ctx.now,
	});
	return true;
}
