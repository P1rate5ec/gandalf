import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
	appointments,
	appointmentTypes,
	productHolds,
	productRequests,
	products,
	resaleHandovers,
	stockItems,
	stockMovements,
} from "../../db/schema.js";
import { canTransitionProductRequest } from "../../domain/lead/index.js";
import { checkSlot, isSlotTakenError, schedulingRules } from "../booking.js";
import { type DbOrTx, inTransaction, isUuid, type Tx } from "../deps.js";
import {
	audit,
	done,
	lockItem,
	no,
	type ResaleDeps,
	type ResaleResult,
} from "./common.js";
import { move } from "./movement.js";

/*
 * What a buyer asked for and the owner decides: a hold, an order, a proposed agreement. His
 * approval takes the units off sale until the hold's end; a hold that lapses puts them back.
 */

type Request = typeof productRequests.$inferSelect;

const NO_REQUEST = no("not_found", "There is no such request.");

export async function lockRequest(
	tx: Tx,
	id: string,
): Promise<Request | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await tx
		.select()
		.from(productRequests)
		.where(eq(productRequests.id, id))
		.for("update");
	return row;
}

/** Units this request keeps off sale now, from its own movements. */
export async function heldFor(db: DbOrTx, request_id: string): Promise<number> {
	const [row] = await db
		.select({
			n: sql<number>`coalesce(sum(${stockMovements.heldDelta}), 0)::int`,
		})
		.from(stockMovements)
		.where(eq(stockMovements.sourceId, request_id));
	return row?.n ?? 0;
}

export async function itemOfProduct(tx: Tx, product_id: string) {
	const [row] = await tx
		.select({ id: stockItems.id })
		.from(stockItems)
		.where(eq(stockItems.productId, product_id));
	return row === undefined ? undefined : lockItem(tx, row.id);
}

async function setStatus(
	tx: Tx,
	deps: ResaleDeps,
	request: Request,
	status: Request["status"],
): Promise<void> {
	await tx
		.update(productRequests)
		.set({ status, updatedAt: deps.clock.now() })
		.where(eq(productRequests.id, request.id));
}

/** What the owner was shown; a request that says something else by now is refused. */
export interface SeenRequest {
	readonly quantity: number;
	readonly unit_price_minor: number | null;
	readonly currency: string | null;
}
const CHANGED = no("changed", "The request changed since. Read it again.");
const changed = (request: Request, seen: SeenRequest | undefined): boolean =>
	seen !== undefined &&
	(seen.quantity !== request.quantity ||
		seen.unit_price_minor !== request.unitPriceCents ||
		seen.currency !== request.currency);

/** The owner's yes or no. A yes on tracked stock holds the units until `hold_until`. */
export async function decideRequest(
	deps: ResaleDeps,
	input: {
		product_request_id: string;
		approve: boolean;
		hold_until: Date | null;
		seen?: SeenRequest;
	},
): Promise<ResaleResult<{ product_request_id: string; held: number }>> {
	await releaseLapsed(deps);
	return inTransaction(deps, async (tx) => {
		const request = await lockRequest(tx, input.product_request_id);
		if (request === undefined) return NO_REQUEST;
		if (changed(request, input.seen)) return CHANGED;
		const to = input.approve ? "approved" : "rejected";
		if (!canTransitionProductRequest(request.status, to, "owner").ok)
			return no(
				"invalid_transition",
				`A request that is ${request.status} cannot be ${to}.`,
			);
		let held = 0;
		if (input.approve) {
			const until = input.hold_until;
			if (until === null || until.getTime() <= deps.clock.now().getTime())
				return no(
					"no_hold_end",
					"Say until when it is held: a time that is still to come.",
				);
			const item = await itemOfProduct(tx, request.productId);
			if (item !== undefined) {
				const moved = await move(tx, deps, item, {
					kind: "hold",
					deltas: { held: request.quantity },
					source_id: request.id,
				});
				if (moved === false)
					return no("not_enough", "There are not that many for sale.");
				held = request.quantity;
			}
			await tx
				.insert(productHolds)
				.values({
					productRequestId: request.id,
					expiresAt: until,
					recordedBy: "owner",
					recordedAt: deps.clock.now(),
				})
				.onConflictDoUpdate({
					target: productHolds.productRequestId,
					set: { expiresAt: until, recordedAt: deps.clock.now() },
				});
		}
		await setStatus(tx, deps, request, to);
		await audit(
			tx,
			deps,
			input.approve ? "request_approved" : "request_rejected",
			"product_request",
			request.id,
			{ held },
		);
		return done({ product_request_id: request.id, held });
	});
}

/** The owner lets an approved request go: its units are for sale again. */
export function cancelRequest(
	deps: ResaleDeps,
	input: { product_request_id: string; seen?: SeenRequest },
): Promise<ResaleResult<{ product_request_id: string; held: number }>> {
	return inTransaction(deps, async (tx) => {
		const request = await lockRequest(tx, input.product_request_id);
		if (request === undefined) return NO_REQUEST;
		if (changed(request, input.seen)) return CHANGED;
		if (!canTransitionProductRequest(request.status, "cancelled", "owner").ok)
			return no("invalid_transition", `The request is ${request.status}.`);
		const held = await release(tx, deps, request, "release", "owner");
		await setStatus(tx, deps, request, "cancelled");
		await audit(tx, deps, "request_cancelled", "product_request", request.id, {
			released: held,
		});
		return done({ product_request_id: request.id, held });
	});
}

async function release(
	tx: Tx,
	deps: ResaleDeps,
	request: Request,
	kind: "release" | "hold_lapsed",
	by: "owner" | "system",
): Promise<number> {
	const held = await heldFor(tx, request.id);
	if (held <= 0) return 0;
	const item = await itemOfProduct(tx, request.productId);
	if (item === undefined) return 0;
	await move(tx, deps, item, {
		kind,
		deltas: { held: -held },
		source_id: request.id,
		by,
	});
	return held;
}

/**
 * Puts back the units of every approved hold whose end has passed. Run by the desk before it
 * looks or decides; there is no clock of its own in this lane.
 */
export function releaseLapsed(deps: ResaleDeps): Promise<{ lapsed: number }> {
	return inTransaction(deps, async (tx) => {
		const due = await tx
			.select({ id: productRequests.id })
			.from(productHolds)
			.innerJoin(
				productRequests,
				eq(productRequests.id, productHolds.productRequestId),
			)
			.where(
				and(
					eq(productRequests.status, "approved"),
					lt(productHolds.expiresAt, deps.clock.now()),
				),
			);
		let lapsed = 0;
		for (const { id } of due) {
			const request = await lockRequest(tx, id);
			if (request === undefined || request.status !== "approved") continue;
			const held = await release(tx, deps, request, "hold_lapsed", "system");
			/* A hold on a product with no stock record is the owner's to close. */
			if (held === 0) continue;
			await setStatus(tx, deps, request, "cancelled");
			await audit(
				tx,
				deps,
				"hold_lapsed",
				"product_request",
				id,
				{ released: held },
				"system",
			);
			lapsed += 1;
		}
		return { lapsed };
	});
}

const SLOT_WORDS = "That time cannot be booked.";

/** A pickup or a delivery, under the same slot rules as every other visit. */
export async function bookHandover(
	deps: ResaleDeps,
	input: {
		product_request_id: string;
		kind: "pickup" | "delivery";
		starts_at: Date;
	},
): Promise<ResaleResult<{ appointment_id: string; ends_at: Date }>> {
	const type =
		Object.keys(deps.config.scheduling.types).length === 0
			? undefined
			: input.kind === "pickup"
				? ("pickup_slot" as const)
				: ("delivery_slot" as const);
	const rules = schedulingRules(deps.config, type);
	if (!rules.ok)
		return no(
			"scheduling_disabled",
			`Booking is not set up (${rules.error.reason}).`,
		);
	const { resource_id } = rules.value;
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			const request = await lockRequest(tx, input.product_request_id);
			if (request === undefined) return NO_REQUEST;
			if (request.status !== "approved")
				return no("not_approved", "Approve the request first.");
			if (request.contactId === null)
				return no(
					"no_contact",
					"The buyer is not a contact yet: a visit needs one.",
				);
			const slot = await checkSlot(txDeps, input.starts_at, undefined, type);
			if (!slot.ok)
				return no(
					slot.error.code,
					"reason" in slot.error
						? `${SLOT_WORDS} (${slot.error.reason})`
						: SLOT_WORDS,
				);
			const now = deps.clock.now();
			const appointment_id = deps.ids.uuid();
			await tx.insert(appointments).values({
				id: appointment_id,
				contactId: request.contactId,
				resourceId: resource_id,
				startsAt: slot.value.starts_at,
				endsAt: slot.value.ends_at,
				purpose:
					input.kind === "pickup" ? "Product pickup" : "Product delivery",
				createdAt: now,
				updatedAt: now,
			});
			await tx.insert(appointmentTypes).values({
				appointmentId: appointment_id,
				type: input.kind,
				recordedBy: "owner",
				recordedAt: now,
			});
			await tx.insert(resaleHandovers).values({
				appointmentId: appointment_id,
				productRequestId: request.id,
				kind: input.kind,
				recordedAt: now,
			});
			await audit(tx, deps, "handover_booked", "appointment", appointment_id, {
				kind: input.kind,
				product_request_id: request.id,
			});
			return done({ appointment_id, ends_at: slot.value.ends_at });
		});
	} catch (error) {
		if (isSlotTakenError(error)) return no("slot_taken", SLOT_WORDS);
		throw error;
	}
}

/** Requests the owner has to decide or that keep stock off sale, newest first. */
export function openRequests(deps: ResaleDeps, limit = 100) {
	return deps.db
		.select({
			request: productRequests,
			product: { sku: products.sku, name: products.name },
			hold_ends: productHolds.expiresAt,
		})
		.from(productRequests)
		.innerJoin(products, eq(products.id, productRequests.productId))
		.leftJoin(
			productHolds,
			eq(productHolds.productRequestId, productRequests.id),
		)
		.where(
			inArray(productRequests.status, ["pending_owner_approval", "approved"]),
		)
		.orderBy(desc(productRequests.updatedAt))
		.limit(limit);
}
