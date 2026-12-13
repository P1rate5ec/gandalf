import {
	and,
	count,
	eq,
	exists,
	gte,
	inArray,
	lt,
	ne,
	notInArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import {
	appointments,
	calls,
	callTurns,
	contacts,
	jobSites,
	leads,
	liveCallRequests,
	outboundMessages,
	productRequests,
	tasks,
} from "../db/schema.js";
import type { ActorType } from "../domain/shared/enums.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import {
	type DbOrTx,
	inTransaction,
	isUuid,
	type ServiceDeps,
} from "./deps.js";
import {
	CLOSED_LEAD,
	OPEN_MESSAGE,
	OPEN_REQUEST,
	OPEN_TASK,
} from "./retention_age_plan.js";
import {
	type DeletionCounts,
	eraseLocked,
	lockContact,
} from "./retention_erase.js";
import { DELETED, EXPIRED } from "./retention_markers.js";
import { officeIsActive } from "./retention_office.js";

export type { DeletionCounts } from "./retention_erase.js";

const MS_PER_DAY = 86_400_000;

export type AgeEraseResult =
	| { ok: true }
	| { ok: false; code: "not_found" | "active" };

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
		const contact = await lockContact(tx, contact_id);
		if (contact === undefined) return err({ code: "not_found" as const });
		if (contact.deletedAt !== null)
			return err({ code: "already_deleted" as const });
		return ok(await eraseLocked(tx, contact, actor, now, undefined));
	});
}

/**
 * Erase for the age purge (Task 8, review I-2); only `purgeExpiredPersonalData` calls
 * it. Inside one transaction, after locking the contact: re-run the keep test for this
 * one contact (any call by contact or by its number started at or after inactiveBefore;
 * any open or pending work; any record changed at or after inactiveBefore; any
 * appointment ending at or after inactiveBefore) and return { ok: false, code:
 * "active" } writing nothing if one is found. Otherwise erase as deleteContactData
 * does, but every UPDATE is limited to rows older than inactiveBefore, so a row that
 * a concurrent transaction commits after the keep test is never touched.
 */
export async function eraseInactiveContact(
	deps: ServiceDeps,
	contact_id: string,
	inactiveBefore: Date,
	actor: "system",
): Promise<AgeEraseResult> {
	if (!isUuid(contact_id)) return { ok: false, code: "not_found" };
	const now = deps.clock.now();
	return inTransaction(deps, async (tx): Promise<AgeEraseResult> => {
		const contact = await lockContact(tx, contact_id);
		if (contact === undefined || contact.deletedAt !== null)
			return { ok: false, code: "not_found" };
		const active =
			(await officeIsActive(tx, contact.id, inactiveBefore)) ||
			(await contactIsActive(
				tx,
				{
					id: contact.id,
					phone: contact.phoneE164,
					ownership: contact.phoneOwnership,
				},
				inactiveBefore,
			));
		if (active) return { ok: false, code: "active" };
		await eraseLocked(tx, contact, actor, now, inactiveBefore);
		return { ok: true };
	});
}

/**
 * Task 8 (review I-2): the keep test of `assessContacts` for one contact, re-run in one
 * statement inside the age erase's transaction, after the contact row is locked. True
 * when the contact has a call (by contact, or from its number under any ownership)
 * started at or after `since`; an appointment ending at or after `since`; open work or
 * work changed at or after `since` among its rows (by contact, or on a call from its
 * own line); or a job site created or verified at or after `since`. Every date the
 * age erase limits its UPDATEs on is tested here, so with nothing concurrent those
 * limits never narrow the erase.
 */
async function contactIsActive(
	db: DbOrTx,
	contact: { id: string; phone: string | null; ownership: string | null },
	since: Date,
): Promise<boolean> {
	const { id, phone } = contact;
	const anyCall =
		phone === null
			? eq(calls.contactId, id)
			: or(eq(calls.contactId, id), eq(calls.fromE164, phone));
	const ownCall =
		phone === null || contact.ownership !== "caller_id"
			? eq(calls.contactId, id)
			: anyCall;
	const ownCalls = db.select({ id: calls.id }).from(calls).where(ownCall);
	const ownWork = (t: typeof leads | typeof tasks | typeof productRequests) =>
		or(eq(t.contactId, id), inArray(t.callId, ownCalls));
	const any = (table: PgTable, where: SQL | undefined) =>
		exists(db.select({ one: sql`1` }).from(table).where(where));
	const [row] = await db
		.select({ id: contacts.id })
		.from(contacts)
		.where(
			and(
				eq(contacts.id, id),
				or(
					any(calls, and(anyCall, gte(calls.startedAt, since))),
					any(
						appointments,
						and(
							eq(appointments.contactId, id),
							gte(appointments.endsAt, since),
						),
					),
					any(
						jobSites,
						and(
							eq(jobSites.contactId, id),
							or(
								gte(jobSites.createdAt, since),
								gte(jobSites.addressVerifiedAt, since),
							),
						),
					),
					any(
						leads,
						and(
							ownWork(leads),
							or(
								gte(leads.updatedAt, since),
								notInArray(leads.status, [...CLOSED_LEAD]),
							),
						),
					),
					any(
						tasks,
						and(
							ownWork(tasks),
							or(
								gte(tasks.updatedAt, since),
								inArray(tasks.status, [...OPEN_TASK]),
							),
						),
					),
					any(
						productRequests,
						and(
							ownWork(productRequests),
							or(
								gte(productRequests.updatedAt, since),
								eq(productRequests.status, OPEN_REQUEST),
							),
						),
					),
					any(
						outboundMessages,
						and(
							or(
								eq(outboundMessages.contactId, id),
								inArray(outboundMessages.callId, ownCalls),
							),
							or(
								gte(outboundMessages.createdAt, since),
								eq(outboundMessages.status, OPEN_MESSAGE),
							),
						),
					),
				),
			),
		);
	return row !== undefined;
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
		// The owner's lines into those calls (D-165) expire with their transcript.
		if (oldCalls.length > 0)
			await tx
				.update(liveCallRequests)
				.set({ text: EXPIRED })
				.where(
					and(
						inArray(liveCallRequests.callId, oldCalls),
						eq(liveCallRequests.kind, "say"),
						ne(liveCallRequests.text, EXPIRED),
						ne(liveCallRequests.text, DELETED),
					),
				);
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
