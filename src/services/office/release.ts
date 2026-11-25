import { eq } from "drizzle-orm";
import {
	changeOrders,
	estimates,
	invoices,
	purchaseRequests,
} from "../../db/schema.js";
import type { ServiceDeps, Tx } from "../deps.js";
import { done, type OwnerResult } from "../follow_ups/owner_common.js";
import { changeOrderSent, changeOrderTakenBack } from "./change_orders.js";
import { estimateSent, estimateTakenBack } from "./estimates.js";
import { invoiceIssued, invoiceTakenBack } from "./invoices.js";
import type { Channel } from "./messages.js";
import { purchaseRequestSent, purchaseRequestTakenBack } from "./purchases.js";

/*
 * The document a waiting message carries. The owner's release of the message (and nothing
 * else) sends or issues it, in the release's own transaction; dropping the message takes the
 * document back. A message that carries no document, or one that went on without it, is none
 * of the office's business.
 */

export const DOCUMENT_KINDS = [
	"estimate",
	"change_order",
	"invoice",
	"purchase_request",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export interface CarriedDocument {
	readonly kind: DocumentKind;
	readonly id: string;
	readonly number: number;
	readonly state: string;
	release(message: {
		id: string;
		channel: string;
	}): Promise<OwnerResult<unknown>>;
	takeBack(): Promise<unknown>;
}

const WAITS = "awaiting_release";

/** Locks the document the message carries. Called before the message's own row is locked. */
export async function lockCarried(
	tx: Tx,
	deps: ServiceDeps,
	message_id: string,
): Promise<CarriedDocument | undefined> {
	const how = (message: { id: string; channel: string }) => ({
		channel: message.channel as Channel,
		message_id: message.id,
		by_owner: false,
	});
	const [estimate] = await tx
		.select()
		.from(estimates)
		.where(eq(estimates.messageId, message_id))
		.for("update");
	if (estimate !== undefined)
		return {
			kind: "estimate",
			id: estimate.id,
			number: estimate.number,
			state: estimate.state,
			release: (message) => estimateSent(tx, deps, estimate, how(message)),
			takeBack: () => estimateTakenBack(tx, deps, estimate),
		};
	const [order] = await tx
		.select()
		.from(changeOrders)
		.where(eq(changeOrders.messageId, message_id))
		.for("update");
	if (order !== undefined)
		return {
			kind: "change_order",
			id: order.id,
			number: order.number,
			state: order.state,
			release: (message) => changeOrderSent(tx, deps, order, how(message)),
			takeBack: () => changeOrderTakenBack(tx, deps, order),
		};
	const [invoice] = await tx
		.select()
		.from(invoices)
		.where(eq(invoices.messageId, message_id))
		.for("update");
	if (invoice !== undefined)
		return {
			kind: "invoice",
			id: invoice.id,
			number: invoice.number,
			state: invoice.state,
			release: (message) =>
				invoiceIssued(tx, deps, invoice, { ...how(message), due: undefined }),
			takeBack: () => invoiceTakenBack(tx, deps, invoice),
		};
	const [request] = await tx
		.select()
		.from(purchaseRequests)
		.where(eq(purchaseRequests.messageId, message_id))
		.for("update");
	if (request === undefined) return undefined;
	return {
		kind: "purchase_request",
		id: request.id,
		number: request.number,
		state: request.state,
		release: (message) => purchaseRequestSent(tx, deps, request, how(message)),
		takeBack: () => purchaseRequestTakenBack(tx, deps, request),
	};
}

/** Sends or issues what the message carries, if it still waits for it. */
export async function releaseCarried(
	carried: CarriedDocument | undefined,
	message: { id: string; channel: string },
): Promise<OwnerResult<unknown>> {
	return carried === undefined || carried.state !== WAITS
		? done(undefined)
		: carried.release(message);
}

export async function takeBackCarried(
	carried: CarriedDocument | undefined,
): Promise<void> {
	if (carried?.state === WAITS) await carried.takeBack();
}
