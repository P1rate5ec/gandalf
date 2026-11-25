import type {
	ChangeOrderState,
	EstimateState,
	InvoiceState,
	PurchaseRequestState,
} from "./vocabulary.js";

/**
 * The states of the back office's documents. Every edge is the owner's act: no service moves
 * a document on its own, and nothing a customer or a supplier says moves one. Back from
 * awaiting_release: the owner dropped the waiting message.
 */

type Edges<S extends string> = Readonly<Record<S, readonly S[]>>;

/** Draft again (a new version) is `revise`, not an edge here. */
export const ESTIMATE_EDGES: Edges<EstimateState> = Object.freeze({
	draft: ["approved", "expired"],
	approved: ["awaiting_release", "sent", "expired"],
	awaiting_release: ["approved", "sent", "expired"],
	sent: ["accepted", "declined", "expired"],
	accepted: [],
	declined: [],
	expired: [],
});

/** An accepted estimate is what the job was agreed on: it is changed by a change order. */
export const REVISABLE: readonly EstimateState[] = Object.freeze([
	"draft",
	"approved",
	"awaiting_release",
	"sent",
	"declined",
	"expired",
] as const);

export const CHANGE_ORDER_EDGES: Edges<ChangeOrderState> = Object.freeze({
	draft: ["approved", "cancelled"],
	approved: ["awaiting_release", "sent", "accepted", "declined", "cancelled"],
	awaiting_release: ["approved", "sent", "accepted", "declined", "cancelled"],
	sent: ["accepted", "declined", "cancelled"],
	accepted: [],
	declined: [],
	cancelled: [],
});

/** Paid and part paid follow from the recorded payments; they are never set by hand. */
export const INVOICE_EDGES: Edges<InvoiceState> = Object.freeze({
	draft: ["awaiting_release", "issued", "void"],
	awaiting_release: ["draft", "issued", "void"],
	issued: ["part_paid", "paid", "void"],
	part_paid: ["issued", "paid"],
	paid: ["issued", "part_paid"],
	void: [],
});

export const PURCHASE_REQUEST_EDGES: Edges<PurchaseRequestState> =
	Object.freeze({
		draft: ["awaiting_release", "sent", "cancelled"],
		awaiting_release: ["draft", "sent", "cancelled"],
		sent: ["answered", "closed", "cancelled"],
		answered: ["closed", "cancelled"],
		closed: [],
		cancelled: [],
	});

export function canMove<S extends string>(
	edges: Edges<S>,
	from: string,
	to: string,
): boolean {
	return (
		Object.hasOwn(edges, from) &&
		(edges[from as S] as readonly string[]).includes(to)
	);
}

/** The invoice state its payments make. */
export function invoiceStateFor(
	total_minor: number,
	paid_minor: number,
): "issued" | "part_paid" | "paid" {
	if (paid_minor >= total_minor) return "paid";
	return paid_minor > 0 ? "part_paid" : "issued";
}
