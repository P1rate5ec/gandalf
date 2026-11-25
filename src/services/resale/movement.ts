import { eq } from "drizzle-orm";
import { products, stockItems, stockMovements } from "../../db/schema.js";
import {
	applyDeltas,
	forSale,
	type MovementKind,
	type StockCounts,
	stockState,
} from "../../domain/resale/stock.js";
import type { Tx } from "../deps.js";
import type { ResaleDeps, StockItem } from "./common.js";

/**
 * The one place a count changes. On a locked item: the new counts, the state they put it in,
 * one append-only movement, and the catalogue row, which shows what is for sale and nothing
 * else. False when the movement cannot be (nothing was written).
 */
export async function move(
	tx: Tx,
	deps: ResaleDeps,
	item: StockItem,
	input: {
		readonly kind: MovementKind;
		readonly deltas: Partial<StockCounts>;
		readonly source_id?: string | null;
		readonly by?: "owner" | "system";
		/** Set when this movement is part of the confirmation. */
		readonly confirm?: { readonly product_id: string };
	},
): Promise<StockItem | false> {
	const next = applyDeltas(
		{
			on_hand: item.quantityOnHand,
			held: item.quantityHeld,
			returned: item.quantityReturned,
			sold: item.quantitySold,
		},
		input.deltas,
	);
	if (next === undefined) return false;
	const now = deps.clock.now();
	const confirmed = input.confirm !== undefined || item.confirmedAt !== null;
	const productId = input.confirm?.product_id ?? item.productId;
	const saleable = confirmed && forSale(next) > 0;
	const wasSaleable =
		item.confirmedAt !== null && item.quantityOnHand - item.quantityHeld > 0;
	const [row] = await tx
		.update(stockItems)
		.set({
			state: stockState(confirmed, next),
			quantityOnHand: next.on_hand,
			quantityHeld: next.held,
			quantityReturned: next.returned,
			quantitySold: next.sold,
			...(input.confirm === undefined
				? {}
				: { confirmedAt: now, productId: input.confirm.product_id }),
			/* A hold does not make a thing new: its age counts on through it. */
			...(saleable &&
			!wasSaleable &&
			input.kind !== "release" &&
			input.kind !== "hold_lapsed"
				? { availableSince: now }
				: {}),
			updatedAt: now,
		})
		.where(eq(stockItems.id, item.id))
		.returning();
	const d = input.deltas;
	if (Object.values(d).some((n) => n !== 0))
		await tx.insert(stockMovements).values({
			id: deps.ids.uuid(),
			itemId: item.id,
			kind: input.kind,
			onHandDelta: d.on_hand ?? 0,
			heldDelta: d.held ?? 0,
			returnedDelta: d.returned ?? 0,
			soldDelta: d.sold ?? 0,
			sourceId: input.source_id ?? null,
			recordedBy: input.by ?? "owner",
			at: now,
		});
	if (confirmed && productId !== null)
		await tx
			.update(products)
			.set({
				quantityOnHand: forSale(next),
				isActive: saleable,
				updatedAt: now,
			})
			.where(eq(products.id, productId));
	return row ?? false;
}
