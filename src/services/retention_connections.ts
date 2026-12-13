import { and, eq, lt, or, type SQL, sql } from "drizzle-orm";
import {
	appointments,
	connectionDrafts,
	connectionInvoices,
} from "../db/schema.js";
import type { Tx } from "./deps.js";
import type { ContactRow } from "./retention_erase.js";

/*
 * What the owner's connections read about a person (D-157), on erasure (review F-7 of 2026-12-13,
 * D-161). The rows carry no contact id: a reply or reminder is tied to a person by the address it
 * goes to (`target.to`), a calendar visit by its appointment, and an invoice by the customer's
 * address. All of those rows are deleted: they are copies of what the provider holds or drafts of
 * what may still be made, so nothing is lost here that is not still at the provider. An invoice
 * still open at QuickBooks comes back at the next read while the connection reads invoices; the
 * owner erases it there (FL-226). A row older than `before` only, when the age purge erases.
 */

export interface ConnectionErase {
	readonly drafts: number;
	readonly invoices: number;
}

export async function eraseConnections(
	tx: Tx,
	contact: ContactRow,
	before: Date | undefined,
): Promise<ConnectionErase> {
	const email = contact.email?.trim().toLowerCase() ?? "";
	const visits = (
		await tx
			.select({ id: appointments.id })
			.from(appointments)
			.where(eq(appointments.contactId, contact.id))
	).map((row) => row.id);
	const draftOf: SQL[] = [];
	if (email !== "")
		draftOf.push(
			sql`lower(trim(${connectionDrafts.target} ->> 'to')) = ${email}`,
		);
	if (visits.length > 0)
		draftOf.push(
			sql`${connectionDrafts.target} ->> 'appointment_id' in (${sql.join(
				visits.map((id) => sql`${id}`),
				sql`, `,
			)})`,
		);
	const drafts =
		draftOf.length === 0
			? []
			: await tx
					.delete(connectionDrafts)
					.where(
						and(
							or(...draftOf),
							before === undefined
								? undefined
								: lt(connectionDrafts.createdAt, before),
						),
					)
					.returning({ id: connectionDrafts.id });
	const invoices =
		email === ""
			? []
			: await tx
					.delete(connectionInvoices)
					.where(
						and(
							sql`lower(trim(${connectionInvoices.customerEmail})) = ${email}`,
							before === undefined
								? undefined
								: lt(connectionInvoices.seenAt, before),
						),
					)
					.returning({ id: connectionInvoices.id });
	return { drafts: drafts.length, invoices: invoices.length };
}
