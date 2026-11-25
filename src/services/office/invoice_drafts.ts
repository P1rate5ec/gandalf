import { and, eq, ne } from "drizzle-orm";
import {
	changeOrders,
	contacts,
	estimates,
	invoices,
	jobs,
} from "../../db/schema.js";
import {
	statesAmount,
	statesPercent,
} from "../../domain/office/owner_words.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import type { InvoiceKind, TaxStatus } from "../../domain/office/vocabulary.js";
import {
	addCents,
	bpsOfRoundUp,
	parseDecimalMoney,
} from "../../domain/pricing/index.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { lockUnbilled } from "./change_orders.js";
import { creditsOf, finalFor, LIVE_FINAL } from "./invoice_credits.js";
import {
	type LineInput,
	type PricedDocument,
	type PricedLine,
	priceLines,
	readLines,
	storeLines,
	totalColumns,
} from "./lines.js";
import { ENTERED, NOT_PLAIN, type Origin, ownerQuotes } from "./owner_words.js";

/*
 * Invoices as records. A draft is made from what was agreed (an accepted estimate, accepted
 * change orders), from a deposit the owner named, or from lines priced as an estimate's are.
 * What was agreed is copied as it was agreed, tax included: nothing is priced again.
 */

export interface InvoiceDone {
	readonly invoice_id: string;
	readonly number: number;
	readonly total_minor: number;
	readonly currency: string;
	readonly tax_status: TaxStatus;
}

interface NewInvoice {
	readonly contact_id: string;
	readonly job_id: string | null;
	readonly estimate_id: string | null;
	readonly kind: InvoiceKind;
	readonly title: string;
	readonly credited_minor: number;
	readonly priced: PricedDocument;
}

async function store(
	tx: Tx,
	deps: ServiceDeps,
	input: NewInvoice,
): Promise<OwnerResult<InvoiceDone>> {
	const { priced } = input;
	if (priced.total_minor === 0)
		return refuse("invalid_input", "There is nothing to invoice.");
	const at = deps.clock.now();
	const [row] = await tx
		.insert(invoices)
		.values({
			id: deps.ids.uuid(),
			contactId: input.contact_id,
			jobId: input.job_id,
			estimateId: input.estimate_id,
			kind: input.kind,
			title: input.title,
			creditedMinor: input.credited_minor,
			...totalColumns(priced),
			createdAt: at,
			updatedAt: at,
		})
		.returning();
	if (row === undefined) return refuse("not_found", "Nothing was stored.");
	await storeLines(tx, deps, { invoice_id: row.id }, priced.lines);
	await auditOwner(tx, deps, "invoice_drafted", "invoice", row.id, {
		kind: input.kind,
		total_minor: priced.total_minor,
	});
	return done({
		invoice_id: row.id,
		number: row.number,
		total_minor: row.totalMinor,
		currency: row.currency,
		tax_status: row.taxStatus as TaxStatus,
	});
}

async function liveContact(tx: Tx, id: string): Promise<boolean> {
	if (!isUuid(id)) return false;
	const [row] = await tx
		.select({ deletedAt: contacts.deletedAt })
		.from(contacts)
		.where(eq(contacts.id, id))
		.for("share");
	return row !== undefined && row.deletedAt === null;
}

/** Lines priced from the price book or the owner's words, as an estimate's are. */
export async function draftInvoiceFromLines(
	deps: ServiceDeps,
	input: {
		contact_id: string;
		/** "" for none. */
		job_id: string;
		kind: "progress" | "other";
		title: string;
		lines: readonly LineInput[];
	},
	origin: Origin,
): Promise<OwnerResult<InvoiceDone>> {
	const title = textProblem("title", input.title, 200);
	if (title !== undefined) return refuse("invalid_input", `${title}.`);
	const priced = await priceLines(deps, origin, input.lines);
	if (!priced.ok) return priced;
	return inTransaction(deps, async (tx, txDeps) => {
		if (!(await liveContact(tx, input.contact_id)))
			return refuse("not_found", "There is no such contact.");
		if (input.job_id !== "") {
			const [job] = isUuid(input.job_id)
				? await tx
						.select({ contactId: jobs.contactId })
						.from(jobs)
						.where(eq(jobs.id, input.job_id))
						.for("update")
				: [];
			if (job?.contactId !== input.contact_id)
				return refuse("invalid_input", "That job is not this contact's.");
			const final =
				input.kind === "progress"
					? await finalFor(tx, { job_id: input.job_id })
					: undefined;
			if (final !== undefined) return LIVE_FINAL(final);
		}
		return store(tx, txDeps, {
			contact_id: input.contact_id,
			job_id: input.job_id === "" ? null : input.job_id,
			estimate_id: null,
			kind: input.kind,
			title: input.title.trim(),
			credited_minor: 0,
			priced: priced.value,
		});
	});
}

async function lockAccepted(tx: Tx, estimate_id: string) {
	if (!isUuid(estimate_id)) return undefined;
	const [row] = await tx
		.select()
		.from(estimates)
		.where(eq(estimates.id, estimate_id))
		.for("update");
	return row?.state === "accepted" ? row : undefined;
}

const NOT_ACCEPTED = () =>
	refuse("not_found", "There is no such accepted estimate.");

/** A deposit on an accepted estimate: an amount or a percentage the owner named. */
export async function draftDeposit(
	deps: ServiceDeps,
	input: {
		estimate_id: string;
		/** One of the two; the other is "". */
		amount: string;
		percent: string;
		owner_words: string;
	},
	origin: Origin,
): Promise<OwnerResult<InvoiceDone>> {
	const hasAmount = input.amount.trim() !== "";
	if (hasAmount === (input.percent.trim() !== ""))
		return refuse("invalid_input", "Name an amount or a percentage, not both.");
	const stated = parseDecimalMoney(
		(hasAmount ? input.amount : input.percent).trim(),
	);
	if (!stated.ok) return refuse("invalid_input", "That is not a plain number.");
	if (!hasAmount && (stated.value < 1 || stated.value > 10_000))
		return refuse("invalid_input", "A deposit is at most 100 percent.");
	return inTransaction(deps, async (tx, txDeps) => {
		const row = await lockAccepted(tx, input.estimate_id);
		if (row === undefined) return NOT_ACCEPTED();
		const onPage = origin.kind === "owner_page";
		const quotes =
			origin.kind === "owner_page"
				? []
				: await ownerQuotes(txDeps, origin, input.owner_words);
		const heard =
			onPage ||
			(hasAmount
				? statesAmount(quotes, stated.value, row.currency)
				: statesPercent(quotes, stated.value));
		if (!heard)
			return refuse(
				"not_allowed",
				`The deposit is not in the owner's own words${NOT_PLAIN} Ask the owner for it.`,
			);
		const amount = hasAmount
			? stated.value
			: bpsOfRoundUp(row.totalMinor, stated.value);
		const final = await finalFor(tx, { estimate_id: row.id });
		if (final !== undefined) return LIVE_FINAL(final);
		const earlier = await depositsOf(tx, row.id);
		if (amount === null || earlier + amount > row.totalMinor)
			return refuse(
				"not_allowed",
				"The deposits would be more than the estimate's total.",
			);
		const line: PricedLine = {
			description: `Deposit on estimate ${row.number}`,
			unit: "each",
			quantity: "1",
			unit_minor: amount,
			markup_bps: 0,
			amount_minor: amount,
			tax_class: "standard",
			price_source: "owner",
			price_book_item_id: null,
			owner_words: onPage ? ENTERED : input.owner_words.trim(),
		};
		return store(tx, txDeps, {
			contact_id: row.contactId,
			job_id: row.jobId,
			estimate_id: row.id,
			kind: "deposit",
			title: `Deposit on estimate ${row.number}`,
			credited_minor: 0,
			priced: {
				currency: row.currency,
				lines: [line],
				subtotal_minor: amount,
				/* A part of a total that has the tax in it: no tax is added again. */
				tax_status: row.taxStatus === "unknown" ? "unknown" : "included",
				tax_rate_bps: null,
				tax_minor: null,
				total_minor: amount,
			},
		});
	});
}

/** Totals of the estimate's deposit invoices that are not void, drafts too. */
async function depositsOf(tx: Tx, estimate_id: string): Promise<number> {
	const rows = await tx
		.select({ total: invoices.totalMinor })
		.from(invoices)
		.where(
			and(
				eq(invoices.estimateId, estimate_id),
				eq(invoices.kind, "deposit"),
				ne(invoices.state, "void"),
			),
		);
	return rows.reduce((sum, r) => sum + r.total, 0);
}

interface Agreed {
	readonly lines: readonly PricedLine[];
	readonly currency: string;
	readonly subtotal: number;
	readonly taxStatus: string;
	readonly taxRateBps: number | null;
	readonly tax: number;
	readonly total: number;
}

/** Sums of documents agreed under one currency and one tax rule; never mixed. */
function together(parts: readonly Agreed[]): OwnerResult<Agreed> {
	const [first, ...rest] = parts;
	if (first === undefined)
		return refuse("invalid_input", "There is nothing to invoice.");
	let sum = first;
	for (const next of rest) {
		if (
			next.currency !== sum.currency ||
			next.taxStatus !== sum.taxStatus ||
			next.taxRateBps !== sum.taxRateBps
		)
			return refuse(
				"not_allowed",
				"They were agreed under different currencies or taxes: invoice them one by one.",
			);
		const subtotal = addCents(sum.subtotal, next.subtotal);
		const tax = addCents(sum.tax, next.tax);
		const total = addCents(sum.total, next.total);
		if (subtotal === null || tax === null || total === null)
			return refuse("invalid_input", "The total is too large to compute.");
		sum = {
			...sum,
			lines: [...sum.lines, ...next.lines],
			subtotal,
			tax,
			total,
		};
	}
	return done(sum);
}

const copied = (lines: readonly PricedLine[], label: string): PricedLine[] =>
	lines.map((line) => ({
		...line,
		description: `${label}: ${line.description}`.slice(0, 250),
		price_source: "document",
		owner_words: null,
	}));

/** A job's accepted estimate (less what was billed on it before) and any accepted, unbilled change orders. */
export async function draftJobInvoice(
	deps: ServiceDeps,
	input: {
		job_id: string;
		include_estimate: boolean;
		change_order_ids: readonly string[];
	},
): Promise<OwnerResult<InvoiceDone>> {
	if (!isUuid(input.job_id))
		return refuse("not_found", "There is no such job.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [job] = await tx
			.select()
			.from(jobs)
			.where(eq(jobs.id, input.job_id))
			.for("update");
		if (job === undefined || !(await liveContact(tx, job.contactId)))
			return refuse("not_found", "There is no such job.");
		const parts: Agreed[] = [];
		let credited = 0;
		let estimate_id: string | null = null;
		if (input.include_estimate) {
			const [agreed] = await tx
				.select({ id: estimates.id })
				.from(estimates)
				.where(eq(estimates.jobId, job.id));
			const row = await lockAccepted(tx, agreed?.id ?? "");
			if (row === undefined) return NOT_ACCEPTED();
			const billed = await finalFor(tx, { estimate_id: row.id });
			if (billed !== undefined)
				return refuse(
					"not_allowed",
					`The estimate is already on invoice ${billed}.`,
				);
			estimate_id = row.id;
			const credits = await creditsOf(tx, {
				estimate_id: row.id,
				job_id: job.id,
				currency: row.currency,
				tax_status: row.taxStatus,
			});
			if (!credits.ok) return credits;
			credited = credits.value;
			parts.push({
				lines: copied(
					await readLines(tx, { estimate_id: row.id, version: row.version }),
					`Estimate ${row.number}`,
				),
				currency: row.currency,
				subtotal: row.subtotalMinor,
				taxStatus: row.taxStatus,
				taxRateBps: row.taxRateBps,
				tax: row.taxMinor ?? 0,
				total: row.totalMinor,
			});
		}
		const wanted = [...new Set(input.change_order_ids)];
		const orders = (await lockUnbilled(tx, wanted)).filter(
			(o) => o.jobId === job.id,
		);
		if (orders.length !== wanted.length)
			return refuse(
				"not_allowed",
				"A change order is not this job's, not accepted, or already invoiced.",
			);
		for (const order of orders.sort((a, b) => a.number - b.number))
			parts.push({
				lines: copied(
					await readLines(tx, { change_order_id: order.id }),
					`Change order ${order.number}`,
				),
				currency: order.currency,
				subtotal: order.subtotalMinor,
				taxStatus: order.taxStatus,
				taxRateBps: order.taxRateBps,
				tax: order.taxMinor ?? 0,
				total: order.totalMinor,
			});
		const sum = together(parts);
		if (!sum.ok) return sum;
		const { value } = sum;
		const made = await store(tx, txDeps, {
			contact_id: job.contactId,
			job_id: job.id,
			estimate_id,
			kind: input.include_estimate ? "final" : "progress",
			title: input.include_estimate ? "Work agreed" : "Change orders",
			credited_minor: credited,
			priced: {
				currency: value.currency,
				lines: value.lines,
				subtotal_minor: value.subtotal,
				tax_status: value.taxStatus as TaxStatus,
				tax_rate_bps: value.taxRateBps,
				tax_minor: value.taxStatus === "added" ? value.tax : null,
				total_minor: Math.max(0, value.total - credited),
			},
		});
		if (made.ok)
			for (const order of orders)
				await tx
					.update(changeOrders)
					.set({
						invoiceId: made.value.invoice_id,
						updatedAt: deps.clock.now(),
					})
					.where(eq(changeOrders.id, order.id));
		return made;
	});
}
