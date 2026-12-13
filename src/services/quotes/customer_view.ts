import { createHash } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { estimates, estimateVersions, officeLines } from "../../db/schema.js";
import type { DbOrTx } from "../deps.js";
import { isUuid } from "../deps.js";

/*
 * What a customer is shown of one version of an estimate (lane quotes, D-166): the business's name,
 * the estimate's number, title, notes for the customer (the printed estimate shows them too), terms,
 * lines and sums, exactly as the office priced and stored them, and its last day. Never the price
 * source, the owner's words, markups or costs.
 * The page on the public site, the owner's preview on the phone and the acceptance all read this one
 * function, and the acceptance records the hash of exactly these fields (`version_hash`).
 *
 * Neutral code: it reads three tables by the ids it is given and imports nothing of either world.
 */

export interface CustomerLine {
	readonly description: string;
	readonly unit: string;
	readonly quantity: string;
	/** The price of one unit; null on a marked-up line, which shows its amount only. */
	readonly unit_minor: number | null;
	readonly amount_minor: number;
}

export interface CustomerEstimate {
	readonly estimate_id: string;
	readonly number: number;
	readonly version: number;
	/** The estimate's state now, and the version that is current now. */
	readonly state: string;
	readonly current_version: number;
	readonly title: string;
	/** The notes for the customer (the printed estimate shows them too). */
	readonly notes: string | null;
	readonly terms: string | null;
	readonly currency: string;
	readonly lines: readonly CustomerLine[];
	readonly subtotal_minor: number;
	readonly tax_status: "unknown" | "included" | "added";
	readonly tax_rate_bps: number | null;
	readonly tax_minor: number | null;
	readonly total_minor: number;
	readonly valid_until: Date | null;
	readonly version_made_at: Date;
	/** SHA-256 (hex) of the fields the customer sees: what an acceptance names. */
	readonly version_hash: string;
}

/** "2.5000" is how the database writes 2.5. */
const trimmed = (quantity: string) =>
	quantity.includes(".") ? quantity.replace(/\.?0+$/, "") : quantity;

/** The fields hashed, in a fixed order, as one JSON text. */
export function hashOfShown(
	business: string | null,
	shown: Omit<
		CustomerEstimate,
		"version_hash" | "state" | "current_version" | "version_made_at"
	>,
): string {
	const fixed = {
		v: 1,
		business,
		estimate_id: shown.estimate_id,
		number: shown.number,
		version: shown.version,
		title: shown.title,
		notes: shown.notes,
		terms: shown.terms,
		currency: shown.currency,
		lines: shown.lines.map((l) => [
			l.description,
			l.unit,
			l.quantity,
			l.unit_minor,
			l.amount_minor,
		]),
		subtotal_minor: shown.subtotal_minor,
		tax_status: shown.tax_status,
		tax_rate_bps: shown.tax_rate_bps,
		tax_minor: shown.tax_minor,
		total_minor: shown.total_minor,
		valid_until: shown.valid_until?.toISOString() ?? null,
	};
	return createHash("sha256")
		.update(JSON.stringify(fixed), "utf8")
		.digest("hex");
}

/** One version as the customer sees it; undefined when there is no such estimate or version. */
export async function customerEstimate(
	db: DbOrTx,
	business: string | undefined,
	estimate_id: string,
	version: number,
): Promise<CustomerEstimate | undefined> {
	if (!isUuid(estimate_id) || !Number.isSafeInteger(version) || version < 1)
		return undefined;
	const [head] = await db
		.select({
			number: estimates.number,
			state: estimates.state,
			version: estimates.version,
			validUntil: estimates.validUntil,
		})
		.from(estimates)
		.where(eq(estimates.id, estimate_id));
	if (head === undefined) return undefined;
	const [made] = await db
		.select()
		.from(estimateVersions)
		.where(
			and(
				eq(estimateVersions.estimateId, estimate_id),
				eq(estimateVersions.version, version),
			),
		);
	if (made === undefined) return undefined;
	const rows = await db
		.select({
			description: officeLines.description,
			unit: officeLines.unit,
			quantity: officeLines.quantity,
			unitMinor: officeLines.unitMinor,
			markupBps: officeLines.markupBps,
			amountMinor: officeLines.amountMinor,
		})
		.from(officeLines)
		.where(
			and(
				eq(officeLines.estimateId, estimate_id),
				eq(officeLines.version, version),
			),
		)
		.orderBy(asc(officeLines.seq));
	// A markup is the owner's business: a marked-up line shows its quantity and amount, never a unit
	// price worked back from them here (money is decided in pricing alone).
	const lines: CustomerLine[] = rows.map((r) => ({
		description: r.description,
		unit: r.unit,
		quantity: trimmed(r.quantity),
		unit_minor: r.markupBps === 0 ? r.unitMinor : null,
		amount_minor: r.amountMinor,
	}));
	const shown = {
		estimate_id,
		number: head.number,
		version,
		title: made.title,
		notes: made.notes,
		terms: made.terms,
		currency: made.currency,
		lines,
		subtotal_minor: made.subtotalMinor,
		tax_status: made.taxStatus as CustomerEstimate["tax_status"],
		tax_rate_bps: made.taxRateBps,
		tax_minor: made.taxMinor,
		total_minor: made.totalMinor,
		valid_until: head.validUntil,
	};
	return {
		...shown,
		state: head.state,
		current_version: head.version,
		version_made_at: made.createdAt,
		version_hash: hashOfShown(business ?? null, shown),
	};
}
