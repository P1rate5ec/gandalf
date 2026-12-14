import { and, eq, inArray, isNull, lt, or, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
	appointments,
	calls,
	callTurns,
	contacts,
	jobSites,
	leads,
	liveCallRequests,
	outboundMessages,
	pendingActions,
	productRequests,
	tasks,
	toolInvocations,
} from "../db/schema.js";
import type { ActorType } from "../domain/shared/enums.js";
import { recordAudit } from "./audit.js";
import type { Tx } from "./deps.js";
import { eraseConnections } from "./retention_connections.js";
import { eraseDeliveries } from "./retention_deliveries.js";
import { eraseFollowUps } from "./retention_follow_ups.js";
import {
	DELETED,
	INVOCATION_DELETED,
	TASK_DELETED,
} from "./retention_markers.js";
import { eraseOffice } from "./retention_office.js";
import { eraseOwnerAgentRecord } from "./retention_owner_agent.js";
import { eraseOwnerDay } from "./retention_owner_day.js";
import { removePhotosOfLeads } from "./retention_photos.js";
import { eraseResale } from "./retention_resale.js";

/*
 * R-21: the contact erase, shared by `deleteContactData` (`pnpm contact:delete`) and
 * `eraseInactiveContact` (the age purge), both in retention.ts. Only retention.ts
 * imports this file.
 */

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
	/** Re-review N-3 (D-163): what the connections read and drafted about them (retention_connections.ts). */
	connection_drafts: number;
	connection_invoices: number;
	/** Found only by an address another contact also holds: left in place. */
	connection_drafts_kept: number;
	connection_invoices_kept: number;
}

export type ContactRow = typeof contacts.$inferSelect;

/** Reads the contact and locks its row until the transaction ends. */
export async function lockContact(
	tx: Tx,
	contact_id: string,
): Promise<ContactRow | undefined> {
	const [contact] = await tx
		.select()
		.from(contacts)
		.where(eq(contacts.id, contact_id))
		.for("update");
	return contact;
}

/**
 * The erase itself, on a contact row this transaction has locked. `before` undefined
 * (`pnpm contact:delete`) adds no condition: every WHERE is the same object as before
 * Task 8. With `before` (the age erase) every UPDATE but the locked contact row's
 * also requires its row to be older than `before`.
 */
export async function eraseLocked(
	tx: Tx,
	contact: ContactRow,
	actor: ActorType,
	now: Date,
	before: Date | undefined,
): Promise<DeletionCounts> {
	const contact_id = contact.id;
	const older = (column: AnyPgColumn) =>
		before === undefined ? undefined : lt(column, before);
	const limited = (where: SQL | undefined, limit: SQL | undefined) =>
		limit === undefined ? where : and(where, limit);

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
		await tx
			.select({ id: calls.id })
			.from(calls)
			.where(limited(callCondition, older(calls.startedAt)))
	).map((row) => row.id);
	// Call data ages with its call: the age erase re-checks each call's start in the
	// statement itself (started_at is written once, when the call starts).
	const inCalls = (column: AnyPgColumn) => {
		if (callIds.length === 0) return undefined;
		if (before === undefined) return inArray(column, callIds);
		return inArray(
			column,
			tx
				.select({ id: calls.id })
				.from(calls)
				.where(and(inArray(calls.id, callIds), lt(calls.startedAt, before))),
		);
	};

	await eraseFollowUps(tx, contact, now, before);
	await eraseResale(tx, contact, now, before);
	await eraseOwnerDay(tx, contact, callIds, before);
	await eraseOffice(tx, contact, now, before);
	// Review F-7 (D-161): what the connections read and drafted about them, before the address goes.
	const connected = await eraseConnections(tx, contact, before);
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
			phoneRawVerifiedAt: null,
			emailVerifiedAt: null,
			notes: null,
			deletedAt: now,
			updatedAt: now,
		})
		.where(eq(contacts.id, contact_id));
	const sites = await tx
		.update(jobSites)
		.set({ addressText: DELETED, notes: null, addressVerifiedAt: null })
		.where(
			limited(
				eq(jobSites.contactId, contact_id),
				before === undefined
					? undefined
					: and(
							lt(jobSites.createdAt, before),
							or(
								isNull(jobSites.addressVerifiedAt),
								lt(jobSites.addressVerifiedAt, before),
							),
						),
			),
		)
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
	// The owner's lines into those calls (D-165) go with their transcript.
	const ownerLines = inCalls(liveCallRequests.callId);
	if (ownerLines !== undefined)
		await tx
			.update(liveCallRequests)
			.set({ text: DELETED })
			.where(and(ownerLines, eq(liveCallRequests.kind, "say")));
	const callCond = inCalls(calls.id);
	if (callCond !== undefined) {
		await tx
			.update(calls)
			.set({ fromE164: null, summary: null })
			.where(limited(callCond, older(calls.startedAt)));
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
			limited(
				leadCalls === undefined
					? eq(leads.contactId, contact_id)
					: or(eq(leads.contactId, contact_id), leadCalls),
				older(leads.updatedAt),
			),
		)
		.returning({ id: leads.id });

	await removePhotosOfLeads(
		tx,
		leadRows.map((row) => row.id),
		now,
	);

	const taskCalls = inCalls(tasks.callId);
	const taskRows = await tx
		.update(tasks)
		.set({ title: TASK_DELETED, body: null, updatedAt: now })
		.where(
			limited(
				taskCalls === undefined
					? eq(tasks.contactId, contact_id)
					: or(eq(tasks.contactId, contact_id), taskCalls),
				older(tasks.updatedAt),
			),
		)
		.returning({ id: tasks.id });

	const appointmentRows = await tx
		.update(appointments)
		.set({ purpose: null, visitNumber: null, updatedAt: now })
		.where(
			limited(
				eq(appointments.contactId, contact_id),
				older(appointments.endsAt),
			),
		)
		.returning({ id: appointments.id });

	const messageCalls = inCalls(outboundMessages.callId);
	const messageScope = limited(
		messageCalls === undefined
			? eq(outboundMessages.contactId, contact_id)
			: or(eq(outboundMessages.contactId, contact_id), messageCalls),
		older(outboundMessages.createdAt),
	);
	const cancelled = await tx
		.update(outboundMessages)
		.set({ status: "cancelled" })
		.where(
			and(
				messageScope,
				inArray(outboundMessages.status, ["pending_approval", "approved"]),
			),
		)
		.returning({ id: outboundMessages.id });
	await tx
		.update(outboundMessages)
		.set({ toAddress: DELETED, body: DELETED })
		.where(messageScope);
	await eraseDeliveries(tx, contact, now, before);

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
	// Round 3 (ER-3, OP-21): the erasure itself closes the call's proposed actions (nothing of
	// them is left to confirm), and raises no task: the owner is not asked about a caller who
	// asked to be forgotten.
	if (actionCond !== undefined)
		await tx
			.update(pendingActions)
			.set({
				status: "expired",
				resolvedAt: now,
				result: { closed_by: "system", verdict: "expired", erased: true },
			})
			.where(and(actionCond, eq(pendingActions.status, "proposed")));
	const invocationCond = inCalls(toolInvocations.callId);
	const invocations =
		invocationCond === undefined
			? []
			: await tx
					.update(toolInvocations)
					.set({ args: {}, result: INVOCATION_DELETED })
					.where(invocationCond)
					.returning({ id: toolInvocations.id });

	const requestCalls = inCalls(productRequests.callId);
	const requestRows = await tx
		.update(productRequests)
		.set({ terms: null, updatedAt: now })
		.where(
			limited(
				requestCalls === undefined
					? eq(productRequests.contactId, contact_id)
					: or(eq(productRequests.contactId, contact_id), requestCalls),
				older(productRequests.updatedAt),
			),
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
		connection_drafts: connected.drafts,
		connection_invoices: connected.invoices,
		connection_drafts_kept: connected.drafts_kept,
		connection_invoices_kept: connected.invoices_kept,
	};
	const agentTasks = await eraseOwnerAgentRecord(tx, contact_id, now, before);
	if (agentTasks > 0)
		await recordAudit(tx, {
			actor_type: actor,
			action: "owner_agent_record_erased",
			entity_type: "contact",
			entity_id: contact_id,
			data: { tasks: agentTasks },
			at: now,
		});
	await recordAudit(tx, {
		actor_type: actor,
		action: "contact_deleted",
		entity_type: "contact",
		entity_id: contact_id,
		data: { ...counts },
		at: now,
	});
	return counts;
}
