import { eq, inArray } from "drizzle-orm";
import {
	changeOrders,
	estimates,
	invoices,
	purchaseRequests,
} from "../../db/schema.js";
import { isUuid, type ServiceDeps, type Tx } from "../deps.js";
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

/** A document as it was on the screen: what a yes, or a no, to its message covers. */
export interface DocumentSeen {
	readonly kind: DocumentKind;
	readonly id: string;
	/** An estimate's own; the other kinds have none and say 0, as elsewhere in the office. */
	readonly version: number;
	readonly updated_at_ms: number;
}

export interface DocumentShown extends DocumentSeen {
	readonly number: number;
	readonly total_minor: number | null;
	readonly currency: string | null;
}

export interface CarriedDocument extends DocumentSeen {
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
			version: estimate.version,
			updated_at_ms: estimate.updatedAt.getTime(),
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
			version: 0,
			updated_at_ms: order.updatedAt.getTime(),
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
			version: 0,
			updated_at_ms: invoice.updatedAt.getTime(),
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
		version: 0,
		updated_at_ms: request.updatedAt.getTime(),
		number: request.number,
		state: request.state,
		release: (message) => purchaseRequestSent(tx, deps, request, how(message)),
		takeBack: () => purchaseRequestTakenBack(tx, deps, request),
	};
}

/** What each of these messages carries, read for the eye: no lock is taken or waited for. */
export async function readCarried(
	deps: ServiceDeps,
	message_ids: readonly string[],
): Promise<Map<string, DocumentShown>> {
	const found = new Map<string, DocumentShown>();
	const ids = message_ids.filter((id) => isUuid(id));
	if (ids.length === 0) return found;
	// The order of lockCarried: a message is never shown with another document than the one locked.
	const add = (
		kind: DocumentKind,
		rows: readonly {
			readonly id: string;
			readonly messageId: string | null;
			readonly number: number;
			readonly updatedAt: Date;
			readonly version?: number;
			readonly totalMinor?: number;
			readonly currency?: string;
		}[],
	) => {
		for (const row of rows)
			if (row.messageId !== null && !found.has(row.messageId))
				found.set(row.messageId, {
					kind,
					id: row.id,
					version: row.version ?? 0,
					updated_at_ms: row.updatedAt.getTime(),
					number: row.number,
					total_minor: row.totalMinor ?? null,
					currency: row.currency ?? null,
				});
	};
	const { db } = deps;
	add(
		"estimate",
		await db.select().from(estimates).where(inArray(estimates.messageId, ids)),
	);
	add(
		"change_order",
		await db
			.select()
			.from(changeOrders)
			.where(inArray(changeOrders.messageId, ids)),
	);
	add(
		"invoice",
		await db.select().from(invoices).where(inArray(invoices.messageId, ids)),
	);
	add(
		"purchase_request",
		await db
			.select()
			.from(purchaseRequests)
			.where(inArray(purchaseRequests.messageId, ids)),
	);
	return found;
}

/** True when what is carried now is what was shown; null is a message shown without one. */
export function sameDocument(
	carried: CarriedDocument | undefined,
	seen: DocumentSeen | null,
): boolean {
	if (carried === undefined || seen === null)
		return carried === undefined && seen === null;
	return (
		carried.kind === seen.kind &&
		carried.id === seen.id &&
		carried.version === seen.version &&
		carried.updated_at_ms === seen.updated_at_ms
	);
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
