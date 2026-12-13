import {
	and,
	count,
	eq,
	isNull,
	lt,
	ne,
	not,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { Database } from "../db/handle.js";
import {
	appointments,
	connectionDrafts,
	connectionInvoices,
	contacts,
} from "../db/schema.js";
import type { Tx } from "./deps.js";
import type { ContactRow } from "./retention_erase.js";

/*
 * What the owner's connections read about a person (D-157), on erasure (review F-7 of 2026-12-13,
 * D-161; re-review N-3, D-163). The rows carry no contact id: a calendar visit is tied to a person
 * by its appointment (whose contact id is stored), a reply or reminder by the address it goes to
 * (`target.to`), and an invoice by the customer's address.
 *
 * - A visit draft of this contact's appointment is always theirs: deleted.
 * - A reply, reminder or invoice found by address is deleted only when no other contact that is
 *   not erased holds the same address (trimmed, lower case). A shared address (a household, a
 *   business mailbox, one a caller merely stated) is no proof that the row is this person's, so
 *   those rows stay and are counted as kept; they go when the last holder of the address is erased.
 *
 * What is deleted is a copy of what the provider holds or a draft of what may still be made. An
 * invoice still open at QuickBooks comes back at the next read while the connection reads invoices;
 * the owner erases it there (FL-226). A row older than `before` only, when the age purge erases.
 * `previewConnectionErase` counts the same selection for the dry run (inspection.ts).
 */

export interface ConnectionErase {
	readonly drafts: number;
	readonly invoices: number;
	/** Found only by an address another contact also holds: left in place. */
	readonly drafts_kept: number;
	readonly invoices_kept: number;
}

interface Selection {
	readonly drafts: SQL | undefined;
	readonly invoices: SQL | undefined;
	readonly drafts_kept: SQL | undefined;
	readonly invoices_kept: SQL | undefined;
}

const NOTHING: Selection = {
	drafts: undefined,
	invoices: undefined,
	drafts_kept: undefined,
	invoices_kept: undefined,
};

async function select(
	db: Tx | Database,
	contact: ContactRow,
	before: Date | undefined,
): Promise<Selection> {
	const email = contact.email?.trim().toLowerCase() ?? "";
	const visits = (
		await db
			.select({ id: appointments.id })
			.from(appointments)
			.where(eq(appointments.contactId, contact.id))
	).map((row) => row.id);
	const shared =
		email !== "" &&
		(
			await db
				.select({ id: contacts.id })
				.from(contacts)
				.where(
					and(
						ne(contacts.id, contact.id),
						isNull(contacts.deletedAt),
						sql`lower(trim(${contacts.email})) = ${email}`,
					),
				)
				.limit(1)
		).length > 0;
	const byVisit =
		visits.length === 0
			? undefined
			: // coalesce: a reply has no appointment id, and `not (null in ...)` would be null.
				sql`coalesce(${connectionDrafts.target} ->> 'appointment_id', '') in (${sql.join(
					visits.map((id) => sql`${id}`),
					sql`, `,
				)})`;
	const draftByAddress =
		email === ""
			? undefined
			: sql`lower(trim(${connectionDrafts.target} ->> 'to')) = ${email}`;
	const invoiceByAddress =
		email === ""
			? undefined
			: sql`lower(trim(${connectionInvoices.customerEmail})) = ${email}`;
	const draftAge =
		before === undefined ? undefined : lt(connectionDrafts.createdAt, before);
	const invoiceAge =
		before === undefined ? undefined : lt(connectionInvoices.seenAt, before);
	const within = (where: SQL | undefined, age: SQL | undefined) =>
		where === undefined ? undefined : and(where, age);
	if (byVisit === undefined && draftByAddress === undefined) return NOTHING;
	if (!shared)
		return {
			drafts: within(
				draftByAddress === undefined
					? byVisit
					: byVisit === undefined
						? draftByAddress
						: or(byVisit, draftByAddress),
				draftAge,
			),
			invoices: within(invoiceByAddress, invoiceAge),
			drafts_kept: undefined,
			invoices_kept: undefined,
		};
	return {
		drafts: within(byVisit, draftAge),
		invoices: undefined,
		drafts_kept: within(
			byVisit === undefined || draftByAddress === undefined
				? draftByAddress
				: and(draftByAddress, not(byVisit)),
			draftAge,
		),
		invoices_kept: within(invoiceByAddress, invoiceAge),
	};
}

async function countDrafts(
	db: Tx | Database,
	where: SQL | undefined,
): Promise<number> {
	if (where === undefined) return 0;
	const [row] = await db
		.select({ n: count() })
		.from(connectionDrafts)
		.where(where);
	return row?.n ?? 0;
}

async function countInvoices(
	db: Tx | Database,
	where: SQL | undefined,
): Promise<number> {
	if (where === undefined) return 0;
	const [row] = await db
		.select({ n: count() })
		.from(connectionInvoices)
		.where(where);
	return row?.n ?? 0;
}

export async function eraseConnections(
	tx: Tx,
	contact: ContactRow,
	before: Date | undefined,
): Promise<ConnectionErase> {
	const chosen = await select(tx, contact, before);
	// Counted before the deletes: a kept row never overlaps a deleted one.
	const drafts_kept = await countDrafts(tx, chosen.drafts_kept);
	const invoices_kept = await countInvoices(tx, chosen.invoices_kept);
	const drafts =
		chosen.drafts === undefined
			? []
			: await tx
					.delete(connectionDrafts)
					.where(chosen.drafts)
					.returning({ id: connectionDrafts.id });
	const invoices =
		chosen.invoices === undefined
			? []
			: await tx
					.delete(connectionInvoices)
					.where(chosen.invoices)
					.returning({ id: connectionInvoices.id });
	return {
		drafts: drafts.length,
		invoices: invoices.length,
		drafts_kept,
		invoices_kept,
	};
}

/** The dry run of `eraseConnections` (no `before`: `pnpm contact:delete` erases at any age). */
export async function previewConnectionErase(
	db: Database,
	contact: ContactRow,
): Promise<ConnectionErase> {
	const chosen = await select(db, contact, undefined);
	return {
		drafts: await countDrafts(db, chosen.drafts),
		invoices: await countInvoices(db, chosen.invoices),
		drafts_kept: await countDrafts(db, chosen.drafts_kept),
		invoices_kept: await countInvoices(db, chosen.invoices_kept),
	};
}
