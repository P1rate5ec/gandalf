import { isCents, isQuantity } from "./money_math.js";

/** One unit's share of a total for several, rounded down to a whole minor unit. */
export function unitOfTotal(
	total_cents: number,
	quantity: number,
): number | null {
	return isCents(total_cents) && isQuantity(quantity)
		? Math.floor(total_cents / quantity)
		: null;
}
