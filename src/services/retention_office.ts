import {
	and,
	eq,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
	changeOrders,
	deliveries,
	estimateAnswers,
	estimates,
	estimateVersions,
	invoices,
	jobPhotos,
	jobs,
	officeLines,
	outboundMessages,
	ownerJobChecklistItems,
	ownerJobNotes,
	purchaseRequests,
	supplierRecords,
	suppliers,
	tasks,
} from "../db/schema.js";
import type { DbOrTx, Tx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";

/*
 * R-21 for the back office (schema_office.ts). An erase blanks every free text about the
 * person, closes what was still open, takes their photos out of view (the file goes with the
 * next sweep, services/office/photos.ts) and keeps the numbers: amounts, dates and payments
 * are the business's books. Reads the schema only; retention*.ts alone import this.
 */

/**
 * FL-336: the reserved "erased" value for a 64-hex hash column (the column must stay 64 hex). No
 * real SHA-256 is all zeros, so it never matches a live comparison: an erased row's hash can't be
 * mistaken for anything shown or sent. Don't use it for any other meaning.
 */
const ERASED_HASH = "0".repeat(64);

const OPEN_ESTIMATES = [
	"draft",
	"approved",
	"awaiting_release",
	"sent",
] as const;
const OPEN_INVOICES = [
	"draft",
	"awaiting_release",
	"issued",
	"part_paid",
] as const;

interface Contact {
	readonly id: string;
	readonly phoneE164: string | null;
	readonly phoneOwnership: string | null;
}

export async function eraseOffice(
	tx: Tx,
	contact: Contact,
	now: Date,
	before: Date | undefined,
): Promise<void> {
	const older = (column: AnyPgColumn): SQL | undefined =>
		before === undefined ? undefined : lt(column, before);
	const ownJobs = tx
		.select({ id: jobs.id })
		.from(jobs)
		.where(eq(jobs.contactId, contact.id));
	/* Their own supplier desk entries, whether linked or only by the same own number. */
	const line =
		contact.phoneOwnership === "caller_id" ? contact.phoneE164 : null;
	const theirs = or(
		eq(suppliers.contactId, contact.id),
		line === null ? undefined : eq(suppliers.phoneE164, line),
	);
	const ownSuppliers = tx
		.select({ id: suppliers.id })
		.from(suppliers)
		.where(theirs);

	const own = {
		estimates: await tx
			.update(estimates)
			.set({ title: DELETED, notes: null, terms: null, updatedAt: now })
			.where(
				and(eq(estimates.contactId, contact.id), older(estimates.updatedAt)),
			)
			.returning({ id: estimates.id }),
		invoices: await tx
			.update(invoices)
			.set({ title: DELETED, updatedAt: now })
			.where(and(eq(invoices.contactId, contact.id), older(invoices.updatedAt)))
			.returning({ id: invoices.id }),
		changeOrders: await tx
			.update(changeOrders)
			.set({ title: DELETED, updatedAt: now })
			.where(
				and(
					inArray(changeOrders.jobId, ownJobs),
					older(changeOrders.updatedAt),
				),
			)
			.returning({ id: changeOrders.id }),
	};
	const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
	if (own.estimates.length > 0) {
		await tx
			.update(estimates)
			.set({ state: "expired", closedAt: now })
			.where(
				and(
					inArray(estimates.id, ids(own.estimates)),
					inArray(estimates.state, [...OPEN_ESTIMATES]),
				),
			);
		await tx
			.update(estimateVersions)
			.set({ title: DELETED, notes: null, terms: null })
			.where(inArray(estimateVersions.estimateId, ids(own.estimates)));
		/* What they typed on the estimate's link (D-166); the version and its hash stay. */
		await tx
			.update(estimateAnswers)
			.set({
				signerName: sql`case when ${estimateAnswers.signerName} is null then null else ${DELETED} end`,
				question: sql`case when ${estimateAnswers.question} is null then null else ${DELETED} end`,
				addressHash: ERASED_HASH,
			})
			.where(inArray(estimateAnswers.estimateId, ids(own.estimates)));
	}
	/* Its waiting message is cancelled below, so it was never asked for. */
	if (own.invoices.length > 0)
		await tx
			.update(invoices)
			.set({ state: "draft", messageId: null, dueOn: null, dueAt: null })
			.where(
				and(
					inArray(invoices.id, ids(own.invoices)),
					eq(invoices.state, "awaiting_release"),
				),
			);
	if (own.changeOrders.length > 0)
		await tx
			.update(changeOrders)
			.set({ state: "cancelled", closedAt: now })
			.where(
				and(
					inArray(changeOrders.id, ids(own.changeOrders)),
					inArray(changeOrders.state, [
						"draft",
						"approved",
						"awaiting_release",
						"sent",
					]),
				),
			);
	const lines = [
		[officeLines.estimateId, ids(own.estimates)],
		[officeLines.changeOrderId, ids(own.changeOrders)],
		[officeLines.invoiceId, ids(own.invoices)],
	] as const;
	for (const [column, documents] of lines)
		if (documents.length > 0)
			await tx
				.update(officeLines)
				.set({
					description: DELETED,
					ownerWords: sql`case when ${officeLines.ownerWords} is null then null else ${DELETED} end`,
				})
				.where(inArray(column, documents));

	const ownTasks = tx
		.select({ id: tasks.id })
		.from(tasks)
		.where(eq(tasks.contactId, contact.id));
	await tx
		.update(supplierRecords)
		.set({ said: DELETED })
		.where(
			and(
				or(
					inArray(supplierRecords.jobId, ownJobs),
					inArray(supplierRecords.supplierId, ownSuppliers),
					inArray(supplierRecords.callTaskId, ownTasks),
				),
				older(supplierRecords.createdAt),
			),
		);
	const requests = await tx
		.update(purchaseRequests)
		.set({ items: DELETED, updatedAt: now })
		.where(
			and(
				or(
					inArray(purchaseRequests.jobId, ownJobs),
					inArray(purchaseRequests.supplierId, ownSuppliers),
				),
				older(purchaseRequests.updatedAt),
			),
		)
		.returning({
			id: purchaseRequests.id,
			messageId: purchaseRequests.messageId,
		});
	if (requests.length > 0)
		await tx
			.update(purchaseRequests)
			.set({ state: "cancelled" })
			.where(
				and(
					inArray(
						purchaseRequests.id,
						requests.map((r) => r.id),
					),
					eq(purchaseRequests.state, "awaiting_release"),
				),
			);
	/* A request's message is the supplier's, so no contact of this person leads to it. */
	const sent = requests.flatMap((r) =>
		r.messageId === null ? [] : [r.messageId],
	);
	if (sent.length > 0)
		await tx
			.update(outboundMessages)
			.set({ toAddress: DELETED, body: DELETED })
			.where(inArray(outboundMessages.id, sent));
	/* Waiting or approved and never sent: there is nothing left to send. */
	await tx
		.update(outboundMessages)
		.set({ status: "cancelled" })
		.where(
			and(
				sent.length === 0
					? eq(outboundMessages.contactId, contact.id)
					: or(
							eq(outboundMessages.contactId, contact.id),
							inArray(outboundMessages.id, sent),
						),
				inArray(outboundMessages.status, ["pending_approval", "approved"]),
				isNull(outboundMessages.sentAt),
				older(outboundMessages.createdAt),
			),
		);
	await tx
		.update(deliveries)
		.set({ items: DELETED, updatedAt: now })
		.where(
			and(
				or(
					inArray(deliveries.jobId, ownJobs),
					inArray(deliveries.supplierId, ownSuppliers),
				),
				older(deliveries.updatedAt),
			),
		);
	await tx
		.update(suppliers)
		.set({
			name: sql`${`${DELETED} `}::text || ${suppliers.id}::text`,
			phoneE164: null,
			email: null,
			notes: null,
			isActive: false,
			updatedAt: now,
		})
		.where(and(theirs, older(suppliers.updatedAt)));
	await tx
		.update(jobPhotos)
		.set({
			caption: null,
			removedAt: sql`coalesce(${jobPhotos.removedAt}, ${now.toISOString()}::timestamptz)`,
		})
		.where(and(inArray(jobPhotos.jobId, ownJobs), older(jobPhotos.createdAt)));
	/* The owner's own notes on their jobs (lane field, D-168): the words go with the contact. */
	await tx
		.update(ownerJobNotes)
		.set({ body: DELETED })
		.where(
			and(
				inArray(ownerJobNotes.jobId, ownJobs),
				older(ownerJobNotes.createdAt),
			),
		);
	/* The lines of their jobs' checklists (lane jobsched, D-185): the owner's words about their job. */
	await tx
		.update(ownerJobChecklistItems)
		.set({ label: DELETED })
		.where(
			and(
				inArray(ownerJobChecklistItems.jobId, ownJobs),
				older(ownerJobChecklistItems.createdAt),
			),
		);
}

/** Rows that lead to no contact, by age alone; and suppliers no longer used. */
export async function expireContactlessOffice(
	tx: Tx,
	cutoff: Date,
): Promise<number> {
	const free = tx
		.select({ id: suppliers.id })
		.from(suppliers)
		.where(isNull(suppliers.contactId));
	const records = await tx
		.update(supplierRecords)
		.set({ said: EXPIRED })
		.where(
			and(
				isNull(supplierRecords.jobId),
				inArray(supplierRecords.supplierId, free),
				lt(supplierRecords.createdAt, cutoff),
				or(
					isNotNull(supplierRecords.decidedAt),
					inArray(supplierRecords.kind, ["quote", "note"]),
				),
			),
		)
		.returning({ id: supplierRecords.id });
	const requests = await tx
		.update(purchaseRequests)
		.set({ items: EXPIRED })
		.where(
			and(
				isNull(purchaseRequests.jobId),
				inArray(purchaseRequests.supplierId, free),
				inArray(purchaseRequests.state, ["closed", "cancelled"]),
				lt(purchaseRequests.updatedAt, cutoff),
			),
		)
		.returning({ id: purchaseRequests.id });
	const expected = await tx
		.update(deliveries)
		.set({ items: EXPIRED })
		.where(
			and(
				isNull(deliveries.jobId),
				inArray(deliveries.supplierId, free),
				inArray(deliveries.state, ["arrived", "cancelled"]),
				lt(deliveries.updatedAt, cutoff),
			),
		)
		.returning({ id: deliveries.id });
	const unused = await tx
		.update(suppliers)
		.set({ phoneE164: null, email: null, notes: null })
		.where(
			and(
				isNull(suppliers.contactId),
				eq(suppliers.isActive, false),
				lt(suppliers.updatedAt, cutoff),
			),
		)
		.returning({ id: suppliers.id });
	return records.length + requests.length + expected.length + unused.length;
}

export interface OfficeActivity {
	readonly contactId: string;
	/** Money or an answer is still awaited. */
	readonly open: boolean;
	readonly at: Date;
}

/** Documents that make a contact a current customer, for the age purge's keep test. */
export async function officeActivity(
	db: DbOrTx,
	contact_id?: string,
): Promise<OfficeActivity[]> {
	const only = (column: AnyPgColumn) =>
		contact_id === undefined ? undefined : eq(column, contact_id);
	const quoted = await db
		.select({
			contactId: estimates.contactId,
			state: estimates.state,
			at: estimates.updatedAt,
		})
		.from(estimates)
		.where(only(estimates.contactId));
	const billed = await db
		.select({
			contactId: invoices.contactId,
			state: invoices.state,
			at: invoices.updatedAt,
		})
		.from(invoices)
		.where(only(invoices.contactId));
	const changed = await db
		.select({
			contactId: jobs.contactId,
			state: changeOrders.state,
			at: changeOrders.updatedAt,
		})
		.from(changeOrders)
		.innerJoin(jobs, eq(jobs.id, changeOrders.jobId))
		.where(only(jobs.contactId));
	const pictured = await db
		.select({ contactId: jobs.contactId, at: jobPhotos.createdAt })
		.from(jobPhotos)
		.innerJoin(jobs, eq(jobs.id, jobPhotos.jobId))
		.where(and(isNull(jobPhotos.removedAt), only(jobs.contactId)));
	const isOpen = (states: readonly string[]) => (row: { state: string }) =>
		states.includes(row.state);
	const openEstimate = isOpen(OPEN_ESTIMATES);
	const openInvoice = isOpen(OPEN_INVOICES);
	return [
		...quoted.map((r) => ({ ...r, open: openEstimate(r) })),
		...billed.map((r) => ({ ...r, open: openInvoice(r) })),
		...changed.map((r) => ({ ...r, open: openEstimate(r) })),
		...pictured.map((r) => ({ ...r, open: false })),
	].map(({ contactId, open, at }) => ({ contactId, open, at }));
}

/** The same test for one contact, inside the age erase's transaction. */
export async function officeIsActive(
	db: DbOrTx,
	contact_id: string,
	since: Date,
): Promise<boolean> {
	return (await officeActivity(db, contact_id)).some(
		(row) => row.open || row.at >= since,
	);
}
