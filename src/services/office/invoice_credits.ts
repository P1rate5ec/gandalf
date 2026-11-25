import { and, eq, inArray, ne, notExists, or } from "drizzle-orm";
import { changeOrders, invoices } from "../../db/schema.js";
import type { InvoiceState } from "../../domain/office/vocabulary.js";
import { addCents } from "../../domain/pricing/index.js";
import type { Tx } from "../deps.js";
import { done, type OwnerResult, refuse } from "../follow_ups/owner_common.js";

/*
 * What a final invoice takes off: the deposits on its estimate and the progress invoices of its
 * job that were really issued. A draft was never asked for, so it is not taken off, and it can
 * no longer be issued once the final stands. A bill for change orders is not part of the estimate.
 */

/** Asked of the customer, and not taken back. */
const BILLED: readonly InvoiceState[] = ["issued", "part_paid", "paid"];

/** The number of the final invoice that stands for this estimate or job. */
export async function finalFor(
	tx: Tx,
	of: { readonly estimate_id: string } | { readonly job_id: string },
): Promise<number | undefined> {
	const [row] = await tx
		.select({ number: invoices.number })
		.from(invoices)
		.where(
			and(
				"estimate_id" in of
					? eq(invoices.estimateId, of.estimate_id)
					: eq(invoices.jobId, of.job_id),
				eq(invoices.kind, "final"),
				ne(invoices.state, "void"),
			),
		);
	return row?.number;
}

export const LIVE_FINAL = (number: number) =>
	refuse(
		"not_allowed",
		`Invoice ${number} is the final one and bills the rest: void it first.`,
	);

/** Issued deposits and progress invoices, summed. The caller holds the job and the estimate. */
export async function creditsOf(
	tx: Tx,
	of: {
		readonly estimate_id: string;
		readonly job_id: string;
		readonly currency: string;
		readonly tax_status: string;
	},
): Promise<OwnerResult<number>> {
	const rows = await tx
		.select({
			number: invoices.number,
			kind: invoices.kind,
			total: invoices.totalMinor,
			currency: invoices.currency,
			taxStatus: invoices.taxStatus,
		})
		.from(invoices)
		.where(
			and(
				inArray(invoices.state, [...BILLED]),
				or(
					and(
						eq(invoices.estimateId, of.estimate_id),
						eq(invoices.kind, "deposit"),
					),
					and(
						eq(invoices.jobId, of.job_id),
						eq(invoices.kind, "progress"),
						notExists(
							tx
								.select({ id: changeOrders.id })
								.from(changeOrders)
								.where(eq(changeOrders.invoiceId, invoices.id)),
						),
					),
				),
			),
		);
	let sum: number | null = 0;
	for (const row of rows) {
		/* A deposit is a part of the estimate's own total, whatever its tax is called. */
		if (
			row.currency !== of.currency ||
			(row.kind === "progress" && row.taxStatus !== of.tax_status)
		)
			return refuse(
				"not_allowed",
				`Invoice ${row.number} is in another currency or under another tax, so it cannot be taken off.`,
			);
		sum = sum === null ? null : addCents(sum, row.total);
	}
	return sum === null
		? refuse("invalid_input", "The total is too large to compute.")
		: done(sum);
}

/** An invoice a live final took off, by its number: such a one cannot be void. */
export async function takenOffBy(
	tx: Tx,
	row: typeof invoices.$inferSelect,
): Promise<number | undefined> {
	if (!BILLED.includes(row.state as InvoiceState)) return undefined;
	return standsBefore(tx, row);
}

/** The live final that an unissued deposit or progress invoice comes too late for. */
export async function standsBefore(
	tx: Tx,
	row: typeof invoices.$inferSelect,
): Promise<number | undefined> {
	if (row.kind === "deposit" && row.estimateId !== null)
		return finalFor(tx, { estimate_id: row.estimateId });
	if (row.kind !== "progress" || row.jobId === null) return undefined;
	const [bill] = await tx
		.select({ id: changeOrders.id })
		.from(changeOrders)
		.where(eq(changeOrders.invoiceId, row.id))
		.limit(1);
	return bill === undefined ? finalFor(tx, { job_id: row.jobId }) : undefined;
}
