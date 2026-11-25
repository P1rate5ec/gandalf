/** The counts of one stock item, and what state they put it in. */

export const STOCK_STATES = [
	"proposed",
	"available",
	"held",
	"sold",
	"returned",
	"written_off",
] as const;
export type StockState = (typeof STOCK_STATES)[number];

export const MOVEMENT_KINDS = [
	"opening",
	"purchase",
	"hold",
	"release",
	"hold_lapsed",
	"sale",
	"return",
	"restock",
	"write_off",
	"count_correction",
] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

export interface StockCounts {
	readonly on_hand: number;
	/** Part of on hand, promised to someone. */
	readonly held: number;
	/** Back from a buyer and not for sale. */
	readonly returned: number;
	readonly sold: number;
}

export const forSale = (c: StockCounts): number => c.on_hand - c.held;

/** A confirmed item's state; a proposal stays one until the owner confirms it. */
export function stockState(confirmed: boolean, c: StockCounts): StockState {
	if (!confirmed) return "proposed";
	if (forSale(c) > 0) return "available";
	if (c.held > 0) return "held";
	if (c.returned > 0) return "returned";
	return c.sold > 0 ? "sold" : "written_off";
}

/** The counts after a movement, or undefined when it cannot be. */
export function applyDeltas(
	c: StockCounts,
	d: Partial<StockCounts>,
): StockCounts | undefined {
	const next = {
		on_hand: c.on_hand + (d.on_hand ?? 0),
		held: c.held + (d.held ?? 0),
		returned: c.returned + (d.returned ?? 0),
		sold: c.sold + (d.sold ?? 0),
	};
	const whole = Object.values(next).every(
		(n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_STOCK,
	);
	return whole && next.held <= next.on_hand ? next : undefined;
}

export const MAX_STOCK = 100_000;
