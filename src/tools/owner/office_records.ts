import {
	shownAddress,
	withoutCardNumbers,
} from "../../domain/delivery/card_address.js";
import { moneyWithCode } from "../../domain/pricing/index.js";
import * as views from "../../services/office/approval_views.js";
import { getChangeOrder } from "../../services/office/change_orders.js";
import { getEstimate } from "../../services/office/estimate_views.js";
import { getInvoice } from "../../services/office/invoices.js";
import type { PricedLine } from "../../services/office/lines.js";
import { NOT_FOUND } from "./results.js";
import type {
	ApprovalRecord,
	OwnerToolContext,
	Recorded,
	RecordValue,
} from "./types.js";

/**
 * What an office act is about, for the owner's yes (types.ts, `record`): the customer or the
 * supplier, the title, the lines and the total in the document's own currency. Every reader
 * returns through cardless(), as approval_facts does: no card number in any text (invariant 6).
 */

type Ctx = Pick<OwnerToolContext, "deps">;
const GONE: Recorded = { ok: false, result: NOT_FOUND };

/** Ids and hashes are passed on as they are: their digits are not words, and a hash binds. */
const kept = (name: string): boolean =>
	name.endsWith("_id") || name.endsWith("_sha256");

/** A value as the owner is shown it: card digits are the mark, an address D-116's line. */
function cardlessValue(name: string, value: RecordValue): RecordValue {
	if (typeof value === "string")
		return kept(name)
			? value
			: name === "to_address"
				? shownAddress(value)
				: withoutCardNumbers(value);
	if (Array.isArray(value))
		return value.map((one: RecordValue) => cardlessValue(name, one));
	if (value !== null && typeof value === "object")
		return cardless(value as ApprovalRecord);
	return value;
}

const cardless = (record: ApprovalRecord): ApprovalRecord =>
	Object.fromEntries(
		Object.entries(record).map(([name, value]) => [
			name,
			cardlessValue(name, value),
		]),
	);

/** A record that was read, with no card number in it. */
const found = (record: ApprovalRecord): Recorded => ({
	ok: true,
	record: cardless(record),
});

const MAX_LINES = 30;
const lineWords = (lines: readonly PricedLine[], currency: string) => [
	...lines
		.slice(0, MAX_LINES)
		.map(
			(l) =>
				`${withoutCardNumbers(l.description).slice(0, 120)}: ${l.quantity} ${l.unit}, ${moneyWithCode(l.amount_minor, currency)}${l.tax_class === "exempt" ? ", tax exempt" : ""}`,
		),
	...(lines.length > MAX_LINES
		? [`and ${lines.length - MAX_LINES} more lines, on its page`]
		: []),
];

interface Doc {
	readonly number: number;
	readonly title: string;
	readonly contact_id: string;
	readonly contact_name: string | null;
	readonly currency: string;
	readonly total_minor: number;
	readonly tax_status: string;
	readonly lines: readonly PricedLine[];
	readonly state: string;
}
const document = (d: Doc): ApprovalRecord => ({
	number: d.number,
	title: d.title,
	recipient_name: d.contact_name ?? "no name",
	contact_id: d.contact_id,
	currency: d.currency,
	total_minor: d.total_minor,
	total: moneyWithCode(d.total_minor, d.currency),
	tax: d.tax_status === "unknown" ? "not included" : d.tax_status,
	lines: lineWords(d.lines, d.currency),
	state_now: d.state,
});

export async function estimateRecord(
	{ deps }: Ctx,
	a: { estimate_id: string },
): Promise<Recorded> {
	const view = await getEstimate(deps, a.estimate_id);
	return view === undefined
		? GONE
		: found({
				...document(view),
				version: view.version,
				valid_until: view.valid_until?.toISOString() ?? "",
			});
}

export async function changeOrderRecord(
	{ deps }: Ctx,
	a: { change_order_id: string },
): Promise<Recorded> {
	const view = await getChangeOrder(deps, a.change_order_id);
	return view === undefined
		? GONE
		: found({ ...document(view), job_id: view.job_id });
}

export async function invoiceRecord(
	{ deps }: Ctx,
	a: { invoice_id: string },
): Promise<Recorded> {
	const view = await getInvoice(deps, a.invoice_id);
	return view === undefined
		? GONE
		: found({
				...document(view),
				kind: view.kind,
				already_paid: moneyWithCode(view.paid_minor, view.currency),
				taken_off: moneyWithCode(view.credited_minor, view.currency),
			});
}

export async function purchaseRequestRecord(
	{ deps }: Ctx,
	a: { purchase_request_id: string },
): Promise<Recorded> {
	const row = await views.purchaseRequestById(deps, a.purchase_request_id);
	return row === undefined
		? GONE
		: found({
				number: row.number,
				recipient_name: row.supplier_name,
				supplier_id: row.supplier_id,
				items: row.items,
				needed_by: row.needed_by ?? "",
				state_now: row.state,
			});
}

/** With the address the message would carry. */
export async function withAddress(
	{ deps }: Ctx,
	read: Recorded,
	channel: "sms" | "email",
): Promise<Recorded> {
	if (!read.ok) return read;
	const { contact_id, supplier_id } = read.record;
	const held =
		typeof contact_id === "string"
			? await views.contactAddress(deps, contact_id, channel)
			: typeof supplier_id === "string"
				? await views.supplierAddress(deps, supplier_id, channel)
				: undefined;
	return found({
		...read.record,
		to_address: held?.address ?? "none on record",
	});
}

/** " total $1,130.00 CAD", once the document was read. */
export const totalOf = (record: ApprovalRecord | undefined): string =>
	typeof record?.total === "string" ? `, total ${record.total}` : "";

/** For an act that states a new title and new lines of its own. */
export async function estimateBrief(
	ctx: Ctx,
	a: { estimate_id: string },
): Promise<Recorded> {
	const view = await getEstimate(ctx.deps, a.estimate_id);
	return view === undefined
		? GONE
		: found({
				number: view.number,
				recipient_name: view.contact_name ?? "no name",
				contact_id: view.contact_id,
				version_now: view.version,
				title_now: view.title,
				total_now: moneyWithCode(view.total_minor, view.currency),
				state_now: view.state,
			});
}

export async function paymentRecord(
	{ deps }: Ctx,
	a: { payment_id: string },
): Promise<Recorded> {
	const row = await views.paymentById(deps, a.payment_id);
	return row === undefined
		? GONE
		: found({
				invoice_number: row.number,
				recipient_name: row.recipient_name ?? "no name",
				contact_id: row.contact_id,
				amount: moneyWithCode(row.amount_minor, row.currency),
				method: row.method,
				received_at: row.received_at.toISOString(),
			});
}

export async function supplierWordsRecord(
	{ deps }: Ctx,
	a: { supplier_record_id: string },
): Promise<Recorded> {
	const row = await views.supplierRecordById(deps, a.supplier_record_id);
	return row === undefined
		? GONE
		: found({
				recipient_name: row.supplier_name,
				supplier_id: row.supplier_id,
				kind: row.kind,
				said: row.said,
				amount:
					row.amount_minor === null || row.currency === null
						? "none"
						: moneyWithCode(row.amount_minor, row.currency),
				state_now: row.state,
			});
}

export async function deliveryRecord(
	{ deps }: Ctx,
	a: { delivery_id: string },
): Promise<Recorded> {
	const row = await views.deliveryById(deps, a.delivery_id);
	return row === undefined
		? GONE
		: found({
				recipient_name: row.supplier_name,
				items: row.items,
				expected_from: row.expected_from.toISOString(),
				expected_to: row.expected_to.toISOString(),
				state_now: row.state,
			});
}

export async function photoRecord(
	{ deps }: Ctx,
	a: { photo_id: string },
): Promise<Recorded> {
	const row = await views.photoById(deps, a.photo_id);
	return row === undefined
		? GONE
		: found({
				job_id: row.job_id,
				recipient_name: row.recipient_name ?? "no name",
				contact_id: row.contact_id,
				stage_now: row.stage,
				caption_now: row.caption ?? "",
				taken_in: row.created_at.toISOString(),
			});
}
