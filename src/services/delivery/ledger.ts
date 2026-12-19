import { and, eq, inArray, lte, sql } from "drizzle-orm";
import type { DeliverySendError } from "../../adapters/messaging/port.js";
import {
	carrierDeliveries,
	outboundMessages,
	ownerAlerts,
	tasks,
} from "../../db/schema.js";
import { lastLook, stoppedWords } from "../../domain/delivery/card_check.js";
import { judge, type Verdict } from "../../domain/delivery/judge.js";
import type { Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps, type Tx } from "../deps.js";
import { type FollowUpContext, loadContext } from "../follow_ups/context.js";
import type { Candidate, Loaded } from "./settings.js";

/*
 * The record of what left. A message is judged and its row written as `sending`, under a lease,
 * in one transaction that only one worker at a time can be in; the provider is asked after it
 * commits. Whatever happens then, the row is there: an answer settles it, and a lease that runs
 * out makes it `unknown`, which nothing sends again (a trigger in the database says so too).
 */

/** Longer than any sender's own deadline. */
export const LEASE_MS = 2 * 60_000;
/** A refused key or a channel with none is the owner's to put right: no try is used up on it. */
const NOT_CONFIGURED_MS = 5 * 60_000;
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;
/** One transaction-level lock: the caps are counted and the row written by one worker at a time. */
const LEDGER_LOCK = 7_262_001;

export interface Begun {
	readonly id: string;
	readonly lease_owner: string;
	readonly loaded: Loaded;
}
export type Beginning =
	| { readonly kind: "begun"; readonly begun: Begun }
	| { readonly kind: "refused"; readonly verdict: Verdict }
	/** Another worker has it, it is settled, or its time to be tried again has not come. */
	| { readonly kind: "taken" };

export type Load = (
	ctx: FollowUpContext,
	candidate: Candidate,
) => Promise<Loaded | undefined>;

/** What would happen to a candidate now; reads only. */
export async function look(
	deps: ServiceDeps,
	candidate: Candidate,
	load: Load,
): Promise<Verdict | "taken"> {
	const now = deps.clock.now();
	if (await isTaken(deps, candidate, now)) return "taken";
	const loaded = await load(await loadContext(deps, now), candidate);
	return loaded === undefined
		? { kind: "hold", reason: "source_gone" }
		: verdictOf(candidate, loaded);
}

/**
 * Every fact, and then (FL-339) one more look at exactly what would leave. The owner's own alerts
 * are the program's words to his configured number and are not held back by it.
 */
function verdictOf(candidate: Candidate, loaded: Loaded): Verdict {
	const verdict = judge(loaded.facts);
	return candidate.recipient_kind === "customer"
		? lastLook(verdict, loaded)
		: verdict;
}

async function rowOf(deps: ServiceDeps, candidate: Candidate) {
	const [row] = await deps.db
		.select()
		.from(carrierDeliveries)
		.where(eq(carrierDeliveries.idempotencyKey, candidate.key));
	return row;
}

async function isTaken(
	deps: ServiceDeps,
	candidate: Candidate,
	now: Date,
): Promise<boolean> {
	const row = await rowOf(deps, candidate);
	return (
		row !== undefined &&
		(row.state !== "retry" || row.notBefore === null || row.notBefore > now)
	);
}

export function begin(
	base: ServiceDeps,
	candidate: Candidate,
	load: Load,
): Promise<Beginning> {
	return inTransaction(base, async (tx, deps): Promise<Beginning> => {
		await tx.execute(sql`select pg_advisory_xact_lock(${LEDGER_LOCK})`);
		const now = deps.clock.now();
		if (await isTaken(deps, candidate, now)) return { kind: "taken" };
		const existing = await rowOf(deps, candidate);
		const loaded = await load(await loadContext(deps, now), candidate);
		if (loaded === undefined)
			return {
				kind: "refused",
				verdict: { kind: "hold", reason: "source_gone" },
			};
		const verdict = verdictOf(candidate, loaded);
		if (verdict.kind === "hold") return { kind: "refused", verdict };
		const id = existing?.id ?? deps.ids.uuid();
		const lease_owner = deps.ids.uuid();
		const going = verdict.kind === "send";
		const set = {
			state: going ? ("sending" as const) : ("blocked" as const),
			attempts: (existing?.attempts ?? 0) + (going ? 1 : 0),
			leaseOwner: going ? lease_owner : null,
			leasedUntil: going ? new Date(now.getTime() + LEASE_MS) : null,
			notBefore: null,
			errorCode: going ? null : verdict.reason,
			updatedAt: now,
		};
		if (existing === undefined)
			await tx.insert(carrierDeliveries).values({
				id,
				source: candidate.source,
				sourceId: candidate.source_id,
				idempotencyKey: candidate.key,
				recipientKind: candidate.recipient_kind,
				contactId: loaded.contact_id,
				channel: loaded.channel,
				toAddress: loaded.address,
				createdAt: now,
				...set,
			});
		else
			await tx
				.update(carrierDeliveries)
				.set(set)
				.where(eq(carrierDeliveries.id, id));
		await audit(
			tx,
			now,
			id,
			going ? "delivery_started" : "delivery_blocked",
			candidate,
			{ channel: loaded.channel, ...(going ? {} : { reason: verdict.reason }) },
		);
		if (!going) {
			await settleSource(tx, candidate, "blocked", verdict.reason, now);
			await tellOwner(tx, deps, loaded, verdict.reason, now);
			return { kind: "refused", verdict };
		}
		return { kind: "begun", begun: { id, lease_owner, loaded } };
	});
}

function audit(
	tx: Tx,
	now: Date,
	id: string,
	action: string,
	candidate: Pick<Candidate, "source" | "source_id">,
	data: Record<string, unknown>,
): Promise<void> {
	return recordAudit(tx, {
		actor_type: "system",
		action,
		entity_type: "carrier_delivery",
		entity_id: id,
		data: { source: candidate.source, source_id: candidate.source_id, ...data },
		at: now,
	});
}

/** A message the last look stopped: one task for the owner, with nothing of the message in it. */
async function tellOwner(
	tx: Tx,
	deps: ServiceDeps,
	loaded: Loaded,
	reason: string,
	now: Date,
): Promise<void> {
	const words = stoppedWords(reason, loaded.channel, loaded.flags);
	if (words === undefined) return;
	const id = deps.ids.uuid();
	await tx.insert(tasks).values({
		id,
		kind: "follow_up",
		title: words.title,
		body: words.body.slice(0, 2000),
		priority: 2,
		contactId: loaded.contact_id,
		createdAt: now,
		updatedAt: now,
	});
	await recordAudit(tx, {
		actor_type: "system",
		action: "task_created",
		entity_type: "task",
		entity_id: id,
		data: { kind: "follow_up", reason },
		at: now,
	});
}

/** The source row's own status follows, so every page that shows it shows the truth. */
async function settleSource(
	tx: Tx,
	candidate: Pick<Candidate, "source" | "source_id">,
	outcome: "sent" | "failed" | "blocked",
	reason: string | null,
	now: Date,
): Promise<void> {
	if (candidate.source === "outbound_message")
		await tx
			.update(outboundMessages)
			.set(
				outcome === "sent"
					? { status: "sent", sentAt: now, error: null }
					: { status: "failed", error: reason },
			)
			.where(
				and(
					eq(outboundMessages.id, candidate.source_id),
					eq(outboundMessages.status, "approved"),
				),
			);
	else if (candidate.source === "owner_alert" && outcome !== "blocked")
		await tx
			.update(ownerAlerts)
			.set({ status: outcome, updatedAt: now })
			.where(
				and(
					eq(ownerAlerts.id, candidate.source_id),
					inArray(
						ownerAlerts.status,
						outcome === "sent" ? ["queued", "failed"] : ["queued"],
					),
				),
			);
}

/** The provider's name, from the channel. */
export const providerOf = (channel: string): "twilio" | "resend" =>
	channel === "email" ? "resend" : "twilio";

type Outcome = "sent" | "retry" | "failed" | "unknown";

/** Writes down the provider's answer. A row settled meanwhile by a callback is left as it is. */
export function finish(
	base: ServiceDeps,
	candidate: Candidate,
	begun: Begun,
	answer: Result<{ provider_message_id: string }, DeliverySendError>,
): Promise<Outcome> {
	return inTransaction(base, async (tx, deps): Promise<Outcome> => {
		const now = deps.clock.now();
		const [row] = await tx
			.select()
			.from(carrierDeliveries)
			.where(eq(carrierDeliveries.id, begun.id))
			.for("update");
		const mine =
			row !== undefined &&
			row.leaseOwner === begun.lease_owner &&
			(row.state === "sending" || row.state === "unknown");
		const keyless = !answer.ok && answer.error.code === "not_configured";
		const wait = keyless
			? NOT_CONFIGURED_MS
			: BACKOFF_MS[(row?.attempts ?? 1) - 1];
		let outcome: Outcome;
		if (answer.ok) outcome = "sent";
		else if (answer.error.code === "unknown") outcome = "unknown";
		else if (answer.error.code === "rejected") outcome = "failed";
		else {
			// Certainly not sent. A lease that ran out meanwhile is past trying again.
			outcome =
				wait === undefined ||
				row?.state !== "sending" ||
				candidate.source === "text_reply"
					? "failed"
					: "retry";
		}
		if (!mine) return outcome;
		const reason = answer.ok
			? null
			: `${answer.error.code}: ${answer.error.message}`.slice(0, 200);
		await tx
			.update(carrierDeliveries)
			.set({
				state: outcome,
				leasedUntil: null,
				notBefore:
					outcome === "retry"
						? new Date(now.getTime() + (wait ?? LEASE_MS))
						: null,
				attempts:
					outcome === "retry" && keyless ? row.attempts - 1 : row.attempts,
				provider: providerOf(row.channel),
				providerMessageId: answer.ok
					? answer.value.provider_message_id
					: row.providerMessageId,
				errorCode: reason,
				updatedAt: now,
			})
			.where(eq(carrierDeliveries.id, begun.id));
		await audit(
			tx,
			now,
			begun.id,
			`delivery_${outcome}`,
			candidate,
			reason === null ? {} : { reason },
		);
		if (outcome === "sent" || outcome === "failed")
			await settleSource(tx, candidate, outcome, reason, now);
		return outcome;
	});
}

/** Leases that ran out without an answer: what was asked may have been done. */
export async function sweepExpired(deps: ServiceDeps): Promise<number> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const rows = await tx
			.update(carrierDeliveries)
			.set({
				state: "unknown",
				leasedUntil: null,
				errorCode: "no_answer",
				updatedAt: now,
			})
			.where(
				and(
					eq(carrierDeliveries.state, "sending"),
					lte(carrierDeliveries.leasedUntil, now),
				),
			)
			.returning();
		for (const row of rows)
			await audit(
				tx,
				now,
				row.id,
				"delivery_unknown",
				{ source: row.source, source_id: row.sourceId },
				{ reason: "no_answer" },
			);
		return rows.length;
	});
}
