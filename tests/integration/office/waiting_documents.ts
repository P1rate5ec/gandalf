import { eq } from "drizzle-orm";
import {
	changeOrders,
	estimates,
	invoices,
	outboundMessages,
	purchaseRequests,
} from "../../../src/db/schema.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { createJob } from "../../../src/services/follow_ups/owner_jobs.js";
import {
	draftChangeOrder,
	sendChangeOrder,
	stepChangeOrder,
} from "../../../src/services/office/change_orders.js";
import {
	draftEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	draftPurchaseRequest,
	sendPurchaseRequest,
} from "../../../src/services/office/purchases.js";
import type { DocumentKind } from "../../../src/services/office/release.js";
import { saveSupplier } from "../../../src/services/office/suppliers.js";
import { draftMessage } from "../../../src/services/owner/crm_acts.js";
import { must } from "../follow_ups/support.js";
import type { TestDeps } from "../services/support.js";
import { ownerLine } from "./support.js";

/*
 * One message of each kind that waits for the owner with a document in it, made the way the
 * product makes it, and a plain draft. For the tests of what a yes covers.
 */

export interface Waiting {
	readonly message_id: string;
	readonly document_id: string;
}
interface Who {
	readonly contact_id: string;
	readonly lead_id: string;
}

const TABLES = {
	estimate: estimates,
	change_order: changeOrders,
	invoice: invoices,
	purchase_request: purchaseRequests,
} as const;

/** The document's own row, whatever its kind. */
export async function documentRow(
	deps: ServiceDeps,
	kind: DocumentKind,
	id: string,
) {
	const table = TABLES[kind] as typeof estimates;
	const [row] = await deps.db.select().from(table).where(eq(table.id, id));
	if (row === undefined) throw new Error("no such document");
	return row;
}

/** What another door (a page, a second process) could have done to it meanwhile. */
export async function touchDocument(
	deps: ServiceDeps,
	kind: DocumentKind,
	id: string,
	set: Record<string, unknown>,
): Promise<void> {
	const table = TABLES[kind] as typeof estimates;
	await deps.db.update(table).set(set).where(eq(table.id, id));
}

const made = (message_id: string | null, document_id: string): Waiting => {
	if (message_id === null) throw new Error("no message waits");
	return { message_id, document_id };
};

let supplierNo = 0;
export async function waitingDocument(
	deps: TestDeps,
	kind: DocumentKind,
	who: Who,
): Promise<Waiting> {
	if (kind === "estimate") {
		const one = await must(
			draftEstimate(
				deps,
				{
					...who,
					product_request_id: "",
					title: "Deck",
					notes: "",
					valid_until: "2030-01-31",
					lines: [ownerLine({ quantity: "1", amount: "1000" })],
				},
				OWNER_PAGE,
			),
		);
		const seen = {
			estimate_id: one.estimate_id,
			version: 1,
			total_minor: one.total_minor,
		};
		await must(stepEstimate(deps, { ...seen, to: "approved" }));
		const sent = await must(sendEstimate(deps, { ...seen, channel: "email" }));
		return made(sent.message_id, one.estimate_id);
	}
	if (kind === "change_order") {
		const job = await must(createJob(deps, { contact_id: who.contact_id }));
		const one = await must(
			draftChangeOrder(
				deps,
				{ job_id: job.job_id, title: "Railing", lines: [ownerLine()] },
				OWNER_PAGE,
			),
		);
		const seen = {
			change_order_id: one.change_order_id,
			total_minor: one.total_minor,
		};
		await must(stepChangeOrder(deps, { ...seen, to: "approved" }));
		const sent = await must(
			sendChangeOrder(deps, { ...seen, channel: "email" }),
		);
		return made(sent.message_id, one.change_order_id);
	}
	if (kind === "invoice") {
		const one = await must(
			draftInvoiceFromLines(
				deps,
				{
					contact_id: who.contact_id,
					job_id: "",
					kind: "other",
					title: "Call-out",
					lines: [ownerLine({ quantity: "1", amount: "100" })],
				},
				OWNER_PAGE,
			),
		);
		await must(
			issueInvoice(deps, {
				invoice_id: one.invoice_id,
				total_minor: one.total_minor,
				due_on: "2030-01-20",
				channel: "email",
			}),
		);
		const row = await documentRow(deps, "invoice", one.invoice_id);
		return made(row.messageId, one.invoice_id);
	}
	supplierNo++;
	const { supplier_id } = await must(
		saveSupplier(deps, {
			supplier_id: "",
			name: `Example Lumber ${supplierNo}`,
			contact_id: "",
			phone: "",
			email: "desk@lumber.test",
			notes: "",
			active: true,
		}),
	);
	const one = await must(
		draftPurchaseRequest(deps, {
			supplier_id,
			job_id: "",
			items: "20 boards",
			needed_by: "",
		}),
	);
	const sent = await must(
		sendPurchaseRequest(deps, { ...one, channel: "email" }),
	);
	return made(sent.message_id, one.purchase_request_id);
}

let draftNo = 0;
/** A message drafted for a contact: no document. */
export async function plainDraft(
	deps: ServiceDeps,
	contact_id: string,
	body: string,
	channel: "sms" | "email" = "sms",
): Promise<string> {
	draftNo++;
	const { message_id } = await must(
		draftMessage(deps, {
			contact_id,
			channel,
			body,
			idempotency_key: `draft-${draftNo}`,
		}),
	);
	return message_id;
}

export async function messageRow(deps: ServiceDeps, id: string) {
	const [row] = await deps.db
		.select()
		.from(outboundMessages)
		.where(eq(outboundMessages.id, id));
	if (row === undefined) throw new Error("no such message");
	return row;
}
