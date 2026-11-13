import { and, inArray, isNotNull, lt, ne, notInArray, sql } from "drizzle-orm";
import {
	appointments,
	calls,
	leads,
	outboundMessages,
	pendingActions,
	productRequests,
	tasks,
	toolInvocations,
} from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { type DbOrTx, inTransaction, type ServiceDeps } from "./deps.js";
import { deleteContactData } from "./retention.js";
import {
	assessContacts,
	type BlankIds,
	CLOSED_LEAD,
	DELETED,
	EXPIRED,
	loadSnapshot,
	OPEN_MESSAGE,
	OPEN_REQUEST,
	OPEN_TASK,
	planRecords,
	TASK_EXPIRED,
} from "./retention_age_plan.js";

/*
 * O-6 part 1: age-based purge. Call data expires `retention.transcript_days` after the
 * call started; business records expire `retention.record_days` after their own last
 * change. A contact who is still a customer (recent call, appointment, recent record,
 * open work) is kept with all its rows. Only `pnpm retention:purge` imports this file.
 */

const MS_PER_DAY = 86_400_000;
const CHUNK = 1000;

export interface AgePurgeCounts {
	calls: number;
	tool_invocations: number;
	pending_actions: number;
	contacts: number;
	call_numbers: number;
	leads: number;
	tasks: number;
	appointments: number;
	product_requests: number;
	outbound_messages: number;
}
export interface AgePurgeSkipped {
	contacts_with_open_work: number;
	not_terminal: number;
	kept_contact: number;
}
export interface AgePurgeResult {
	counts: AgePurgeCounts;
	skipped: AgePurgeSkipped;
	call_cutoff: Date;
	record_cutoff: Date;
}

/** Erases inactive contacts, then expires call data and records, then audits the counts. */
export async function purgeExpiredPersonalData(
	deps: ServiceDeps,
	now: Date,
): Promise<AgePurgeResult> {
	const { call_cutoff, record_cutoff } = cutoffs(deps, now);
	// 1. Contacts: inactive with no open work, erased through the R-21 erase.
	const assessment = assessContacts(await loadSnapshot(deps.db), record_cutoff);
	let erased = 0;
	for (const id of assessment.erase) {
		if ((await deleteContactData(deps, id, "system")).ok) erased++;
	}
	// 2. Call data, in one transaction.
	const callData = await inTransaction(deps, async (tx) => {
		const summaries = await tx
			.update(calls)
			.set({ summary: null })
			.where(summaryWhere(call_cutoff))
			.returning({ id: calls.id });
		const invocations = await tx
			.update(toolInvocations)
			.set({ args: {}, result: { expired: true } })
			.where(invocationWhere(tx, call_cutoff))
			.returning({ id: toolInvocations.id });
		const actions = await tx
			.update(pendingActions)
			.set({
				payload: {},
				payloadHash: EXPIRED,
				readBack: EXPIRED,
				result: null,
			})
			.where(actionWhere(tx, call_cutoff))
			.returning({ id: pendingActions.id });
		return {
			calls: summaries.length,
			tool_invocations: invocations.length,
			pending_actions: actions.length,
		};
	});
	// 3. Records and 4. the audit row, in one transaction. Every contact still present
	// after step 1 is kept (wider than the assessment only if one appeared meanwhile).
	return inTransaction(deps, async (tx) => {
		const snapshot = await loadSnapshot(tx);
		const kept = new Set(snapshot.contacts.map((c) => c.id));
		const plan = planRecords(snapshot, kept, record_cutoff);
		const result: AgePurgeResult = {
			counts: {
				...callData,
				contacts: erased,
				...(await blankRecords(tx, plan.blank, record_cutoff)),
			},
			skipped: {
				contacts_with_open_work: assessment.withOpenWork,
				...plan.skipped,
			},
			call_cutoff,
			record_cutoff,
		};
		await recordAudit(tx, {
			actor_type: "system",
			action: "personal_data_expired",
			data: {
				counts: result.counts,
				skipped: result.skipped,
				call_cutoff: call_cutoff.toISOString(),
				record_cutoff: record_cutoff.toISOString(),
			},
			at: deps.clock.now(),
		});
		return result;
	});
}

/**
 * Dry run: the same selections as counts; writes nothing. Contact, call-data and skip
 * counts are exact. Record counts are an upper bound, because the erase clears some
 * of those rows first.
 */
export async function previewExpiredPersonalData(
	deps: ServiceDeps,
	now: Date,
): Promise<AgePurgeResult> {
	const { call_cutoff, record_cutoff } = cutoffs(deps, now);
	const db = deps.db;
	const snapshot = await loadSnapshot(db);
	const assessment = assessContacts(snapshot, record_cutoff);
	// The erase blanks every call-data row of an erased contact's calls first.
	const notErased = (rows: { callId: string }[]) =>
		rows.filter((r) => !assessment.erasedCallIds.has(r.callId)).length;
	const summaries = await db
		.select({ callId: calls.id })
		.from(calls)
		.where(summaryWhere(call_cutoff));
	const invocations = await db
		.select({ callId: toolInvocations.callId })
		.from(toolInvocations)
		.where(invocationWhere(db, call_cutoff));
	const actions = await db
		.select({ callId: pendingActions.callId })
		.from(pendingActions)
		.where(actionWhere(db, call_cutoff));
	const { blank, skipped } = planRecords(
		snapshot,
		assessment.kept,
		record_cutoff,
	);
	return {
		counts: {
			calls: notErased(summaries),
			tool_invocations: notErased(invocations),
			pending_actions: notErased(actions),
			contacts: assessment.erase.length,
			call_numbers: blank.calls.length,
			leads: blank.leads.length,
			tasks: blank.tasks.length,
			appointments: blank.appointments.length,
			product_requests: blank.product_requests.length,
			outbound_messages: blank.outbound_messages.length,
		},
		skipped: { contacts_with_open_work: assessment.withOpenWork, ...skipped },
		call_cutoff,
		record_cutoff,
	};
}

function cutoffs(deps: ServiceDeps, now: Date) {
	const { transcript_days, record_days } = deps.config.retention;
	return {
		call_cutoff: new Date(now.getTime() - transcript_days * MS_PER_DAY),
		record_cutoff: new Date(now.getTime() - record_days * MS_PER_DAY),
	};
}

const oldCallIds = (db: DbOrTx, cutoff: Date) =>
	db.select({ id: calls.id }).from(calls).where(lt(calls.startedAt, cutoff));
const summaryWhere = (cutoff: Date) =>
	and(lt(calls.startedAt, cutoff), isNotNull(calls.summary));
const invocationWhere = (db: DbOrTx, cutoff: Date) =>
	and(
		inArray(toolInvocations.callId, oldCallIds(db, cutoff)),
		sql`${toolInvocations.result} not in ('{"expired": true}'::jsonb, '{"deleted": true}'::jsonb)`,
	);
const actionWhere = (db: DbOrTx, cutoff: Date) =>
	and(
		inArray(pendingActions.callId, oldCallIds(db, cutoff)),
		notInArray(pendingActions.readBack, [EXPIRED, DELETED]),
	);

async function inChunks(
	ids: readonly string[],
	update: (chunk: string[]) => Promise<unknown[]>,
): Promise<number> {
	let n = 0;
	for (let i = 0; i < ids.length; i += CHUNK)
		n += (await update(ids.slice(i, i + CHUNK))).length;
	return n;
}

/** Blanks the planned rows; each update re-checks age and status in its WHERE clause. */
async function blankRecords(db: DbOrTx, ids: BlankIds, cutoff: Date) {
	const call_numbers = await inChunks(ids.calls, (chunk) =>
		db
			.update(calls)
			.set({ fromE164: null })
			.where(
				and(
					inArray(calls.id, chunk),
					lt(calls.startedAt, cutoff),
					isNotNull(calls.fromE164),
				),
			)
			.returning({ id: calls.id }),
	);
	const leadCount = await inChunks(ids.leads, (chunk) =>
		db
			.update(leads)
			.set({
				jobType: null,
				locationText: null,
				timingText: null,
				budgetText: null,
				details: null,
			})
			.where(
				and(
					inArray(leads.id, chunk),
					lt(leads.updatedAt, cutoff),
					inArray(leads.status, [...CLOSED_LEAD]),
				),
			)
			.returning({ id: leads.id }),
	);
	const taskCount = await inChunks(ids.tasks, (chunk) =>
		db
			.update(tasks)
			.set({ title: TASK_EXPIRED, body: null })
			.where(
				and(
					inArray(tasks.id, chunk),
					lt(tasks.updatedAt, cutoff),
					notInArray(tasks.status, [...OPEN_TASK]),
				),
			)
			.returning({ id: tasks.id }),
	);
	const appointmentCount = await inChunks(ids.appointments, (chunk) =>
		db
			.update(appointments)
			.set({ purpose: null })
			.where(
				and(inArray(appointments.id, chunk), lt(appointments.endsAt, cutoff)),
			)
			.returning({ id: appointments.id }),
	);
	const requestCount = await inChunks(ids.product_requests, (chunk) =>
		db
			.update(productRequests)
			.set({ terms: null })
			.where(
				and(
					inArray(productRequests.id, chunk),
					lt(productRequests.updatedAt, cutoff),
					ne(productRequests.status, OPEN_REQUEST),
				),
			)
			.returning({ id: productRequests.id }),
	);
	const messageCount = await inChunks(ids.outbound_messages, (chunk) =>
		db
			.update(outboundMessages)
			.set({ toAddress: EXPIRED, body: EXPIRED, error: null })
			.where(
				and(
					inArray(outboundMessages.id, chunk),
					lt(outboundMessages.createdAt, cutoff),
					ne(outboundMessages.status, OPEN_MESSAGE),
				),
			)
			.returning({ id: outboundMessages.id }),
	);
	return {
		call_numbers,
		leads: leadCount,
		tasks: taskCount,
		appointments: appointmentCount,
		product_requests: requestCount,
		outbound_messages: messageCount,
	};
}
