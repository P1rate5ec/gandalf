import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { contacts, estimates } from "../../db/schema.js";
import type {
	EstimateState,
	TaxStatus,
} from "../../domain/office/vocabulary.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import { type PricedLine, readLines } from "./lines.js";

/* Reads of estimates, for the pages and the owner's tools. */

export interface EstimateRow {
	readonly id: string;
	readonly number: number;
	readonly version: number;
	readonly state: EstimateState;
	readonly contact_id: string;
	readonly contact_name: string | null;
	readonly lead_id: string | null;
	readonly product_request_id: string | null;
	readonly job_id: string | null;
	readonly title: string;
	readonly notes: string | null;
	/** D-166. */
	readonly terms: string | null;
	readonly currency: string;
	readonly subtotal_minor: number;
	readonly tax_status: TaxStatus;
	readonly tax_rate_bps: number | null;
	readonly tax_minor: number | null;
	readonly total_minor: number;
	readonly valid_until: Date | null;
	/** Its last day is over and it is still open. */
	readonly past_date: boolean;
	readonly sent_at: Date | null;
	readonly updated_at: Date;
	readonly is_seeded: boolean;
}

export interface EstimateView extends EstimateRow {
	readonly lines: readonly PricedLine[];
}

const OPEN: readonly string[] = [
	"draft",
	"approved",
	"awaiting_release",
	"sent",
];

async function rows(
	deps: ServiceDeps,
	where: SQL | undefined,
	limit: number,
): Promise<EstimateRow[]> {
	const now = deps.clock.now();
	const found = await deps.db
		.select({ row: estimates, name: contacts.fullName })
		.from(estimates)
		.innerJoin(contacts, eq(contacts.id, estimates.contactId))
		.where(where)
		.orderBy(desc(estimates.number))
		.limit(limit);
	return found.map(({ row, name }) => ({
		id: row.id,
		number: row.number,
		version: row.version,
		state: row.state as EstimateState,
		contact_id: row.contactId,
		contact_name: name,
		lead_id: row.leadId,
		product_request_id: row.productRequestId,
		job_id: row.jobId,
		title: row.title,
		notes: row.notes,
		terms: row.terms,
		currency: row.currency,
		subtotal_minor: row.subtotalMinor,
		tax_status: row.taxStatus as TaxStatus,
		tax_rate_bps: row.taxRateBps,
		tax_minor: row.taxMinor,
		total_minor: row.totalMinor,
		valid_until: row.validUntil,
		past_date:
			row.validUntil !== null &&
			row.validUntil < now &&
			OPEN.includes(row.state),
		sent_at: row.sentAt,
		updated_at: row.updatedAt,
		is_seeded: row.isSeeded,
	}));
}

export const listEstimates = (
	deps: ServiceDeps,
	states?: readonly EstimateState[],
): Promise<EstimateRow[]> =>
	rows(
		deps,
		states === undefined ? undefined : inArray(estimates.state, [...states]),
		200,
	);

export async function getEstimate(
	deps: ServiceDeps,
	id: string,
): Promise<EstimateView | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await rows(deps, and(eq(estimates.id, id)), 1);
	if (row === undefined) return undefined;
	const lines = await readLines(deps.db, {
		estimate_id: id,
		version: row.version,
	});
	return { ...row, lines };
}
