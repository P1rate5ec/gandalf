import { and, count, eq, inArray, lt, ne, or } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
	appointments,
	calls,
	callTurns,
	contacts,
	jobSites,
	leads,
	outboundMessages,
	pendingActions,
	productRequests,
	tasks,
	toolInvocations,
} from "../db/schema.js";
import type { ActorType } from "../domain/shared/enums.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "./deps.js";

const DELETED = "[deleted]";
const EXPIRED = "[expired]";
const MS_PER_DAY = 86_400_000;

export interface DeletionCounts {
	calls: number;
	turns: number;
	job_sites: number;
	leads: number;
	tasks: number;
	appointments: number;
	messages_cancelled: number;
	pending_actions: number;
	tool_invocations: number;
	product_requests: number;
}

/**
 * R-21: removes a contact's personal data and transcripts in one transaction.
 * The contact row stays (blanked, deleted_at set) so foreign keys hold; the
 * tombstone audit event carries only the contact id and counts.
 */
export async function deleteContactData(
	deps: ServiceDeps,
	contact_id: string,
	actor: ActorType,
): Promise<Result<DeletionCounts, { code: "not_found" | "already_deleted" }>> {
	if (!isUuid(contact_id)) return err({ code: "not_found" });
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [contact] = await tx
			.select()
			.from(contacts)
			.where(eq(contacts.id, contact_id))
			.for("update");
		if (contact === undefined) return err({ code: "not_found" as const });
		if (contact.deletedAt !== null)
			return err({ code: "already_deleted" as const });

		// Calls from the contact's number count as theirs only when that number is the
		// contact's own line (caller_id); a merely stated number may be someone else's.
		const callCondition =
			contact.phoneE164 === null || contact.phoneOwnership !== "caller_id"
				? eq(calls.contactId, contact_id)
				: or(
						eq(calls.contactId, contact_id),
						eq(calls.fromE164, contact.phoneE164),
					);
		const callIds = (
			await tx.select({ id: calls.id }).from(calls).where(callCondition)
		).map((row) => row.id);
		const inCalls = (column: AnyPgColumn) =>
			callIds.length > 0 ? inArray(column, callIds) : undefined;

		await tx
			.update(contacts)
			.set({
				fullName: null,
				phoneE164: null,
				phoneOwnership: null,
				phoneRaw: null,
				email: null,
				preferredContactMethod: null,
				nameVerifiedAt: null,
				phoneVerifiedAt: null,
				emailVerifiedAt: null,
				notes: null,
				deletedAt: now,
				updatedAt: now,
			})
			.where(eq(contacts.id, contact_id));
		const sites = await tx
			.update(jobSites)
			.set({ addressText: DELETED, notes: null, addressVerifiedAt: null })
			.where(eq(jobSites.contactId, contact_id))
			.returning({ id: jobSites.id });

		const turnCondition = inCalls(callTurns.callId);
		const turns =
			turnCondition === undefined
				? []
				: await tx
						.update(callTurns)
						.set({ text: DELETED, metrics: null })
						.where(turnCondition)
						.returning({ id: callTurns.id });
		const callCond = inCalls(calls.id);
		if (callCond !== undefined) {
			await tx
				.update(calls)
				.set({ fromE164: null, summary: null })
				.where(callCond);
		}

		const leadCalls = inCalls(leads.callId);
		const leadRows = await tx
			.update(leads)
			.set({
				jobType: null,
				details: null,
				timingText: null,
				budgetText: null,
				locationText: null,
				updatedAt: now,
			})
			.where(
				leadCalls === undefined
					? eq(leads.contactId, contact_id)
					: or(eq(leads.contactId, contact_id), leadCalls),
			)
			.returning({ id: leads.id });

		const taskCalls = inCalls(tasks.callId);
		const taskRows = await tx
			.update(tasks)
			.set({
				title: "Details removed (contact deleted)",
				body: null,
				updatedAt: now,
			})
			.where(
				taskCalls === undefined
					? eq(tasks.contactId, contact_id)
					: or(eq(tasks.contactId, contact_id), taskCalls),
			)
			.returning({ id: tasks.id });

		const appointmentRows = await tx
			.update(appointments)
			.set({ purpose: null, updatedAt: now })
			.where(eq(appointments.contactId, contact_id))
			.returning({ id: appointments.id });

		const messageCalls = inCalls(outboundMessages.callId);
		const messageScope =
			messageCalls === undefined
				? eq(outboundMessages.contactId, contact_id)
				: or(eq(outboundMessages.contactId, contact_id), messageCalls);
		const cancelled = await tx
			.update(outboundMessages)
			.set({ status: "cancelled" })
			.where(and(messageScope, eq(outboundMessages.status, "pending_approval")))
			.returning({ id: outboundMessages.id });
		await tx
			.update(outboundMessages)
			.set({ toAddress: DELETED, body: DELETED })
			.where(messageScope);

		const actionCond = inCalls(pendingActions.callId);
		const actions =
			actionCond === undefined
				? []
				: await tx
						.update(pendingActions)
						.set({
							payload: {},
							payloadHash: DELETED,
							readBack: DELETED,
							result: null,
						})
						.where(actionCond)
						.returning({ id: pendingActions.id });
		const invocationCond = inCalls(toolInvocations.callId);
		const invocations =
			invocationCond === undefined
				? []
				: await tx
						.update(toolInvocations)
						.set({ args: {}, result: { deleted: true } })
						.where(invocationCond)
						.returning({ id: toolInvocations.id });

		const requestCalls = inCalls(productRequests.callId);
		const requestRows = await tx
			.update(productRequests)
			.set({ terms: null, updatedAt: now })
			.where(
				requestCalls === undefined
					? eq(productRequests.contactId, contact_id)
					: or(eq(productRequests.contactId, contact_id), requestCalls),
			)
			.returning({ id: productRequests.id });

		const counts: DeletionCounts = {
			calls: callIds.length,
			turns: turns.length,
			job_sites: sites.length,
			leads: leadRows.length,
			tasks: taskRows.length,
			appointments: appointmentRows.length,
			messages_cancelled: cancelled.length,
			pending_actions: actions.length,
			tool_invocations: invocations.length,
			product_requests: requestRows.length,
		};
		await recordAudit(tx, {
			actor_type: actor,
			action: "contact_deleted",
			entity_type: "contact",
			entity_id: contact_id,
			data: { ...counts },
			at: now,
		});
		return ok(counts);
	});
}

/** Blanks transcripts of calls that started more than `retention.transcript_days` before `now`. */
export async function purgeExpiredTranscripts(
	deps: ServiceDeps,
	now: Date,
): Promise<{ turns: number; cutoff: Date }> {
	const cutoff = new Date(
		now.getTime() - deps.config.retention.transcript_days * MS_PER_DAY,
	);
	return inTransaction(deps, async (tx) => {
		const oldCalls = (
			await tx
				.select({ id: calls.id })
				.from(calls)
				.where(lt(calls.startedAt, cutoff))
		).map((r) => r.id);
		const purged =
			oldCalls.length === 0
				? []
				: await tx
						.update(callTurns)
						.set({ text: EXPIRED, metrics: null })
						.where(
							and(
								inArray(callTurns.callId, oldCalls),
								ne(callTurns.text, EXPIRED),
								ne(callTurns.text, DELETED),
							),
						)
						.returning({ id: callTurns.id });
		await recordAudit(tx, {
			actor_type: "system",
			action: "transcripts_purged",
			data: {
				turns: purged.length,
				calls: oldCalls.length,
				cutoff: cutoff.toISOString(),
			},
			at: deps.clock.now(),
		});
		return { turns: purged.length, cutoff };
	});
}

/** Dry run of `purgeExpiredTranscripts`: same selection, counts only, no writes. */
export async function previewExpiredTranscripts(
	deps: ServiceDeps,
	now: Date,
): Promise<{ turns: number; calls: number; cutoff: Date }> {
	const cutoff = new Date(
		now.getTime() - deps.config.retention.transcript_days * MS_PER_DAY,
	);
	const oldCalls = (
		await deps.db
			.select({ id: calls.id })
			.from(calls)
			.where(lt(calls.startedAt, cutoff))
	).map((r) => r.id);
	if (oldCalls.length === 0) return { turns: 0, calls: 0, cutoff };
	const [row] = await deps.db
		.select({ n: count() })
		.from(callTurns)
		.where(
			and(
				inArray(callTurns.callId, oldCalls),
				ne(callTurns.text, EXPIRED),
				ne(callTurns.text, DELETED),
			),
		);
	return { turns: row?.n ?? 0, calls: oldCalls.length, cutoff };
}
