/**
 * Integer money arithmetic. Everything is integer cents or integer basis points
 * (1 bp = 0.01%). Products are computed in BigInt so a large price times a large
 * quantity can never silently lose precision; results come back only if they are
 * safe integers.
 */

export const BPS_DENOMINATOR = 10_000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export function isCents(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function toSafeInteger(value: bigint): number | null {
	return value >= 0n && value <= MAX_SAFE ? Number(value) : null;
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
	return (numerator + denominator - 1n) / denominator;
}

/**
 * price after taking `discount_bps` off `list_cents`, rounded UP to the next cent in
 * the seller's favour, so a discount never exceeds its basis-point limit.
 */
export function priceAfterDiscount(
	list_cents: number,
	discount_bps: number,
): number {
	const capped = Math.min(Math.max(discount_bps, 0), BPS_DENOMINATOR);
	const result = ceilDiv(
		BigInt(list_cents) * BigInt(BPS_DENOMINATOR - capped),
		BigInt(BPS_DENOMINATOR),
	);
	return Number(result);
}

/** Exact `a * b` as a safe integer, or null on overflow. */
export function multiplyCents(a: number, b: number): number | null {
	return toSafeInteger(BigInt(a) * BigInt(b));
}

/** cents * bps / 10000 rounded up (deposits). null on overflow. */
export function bpsOfRoundUp(cents: number, bps: number): number | null {
	return toSafeInteger(
		ceilDiv(BigInt(cents) * BigInt(bps), BigInt(BPS_DENOMINATOR)),
	);
}

/** cents * bps / 10000 rounded half up (tax). null on overflow. */
export function bpsOfRoundHalfUp(cents: number, bps: number): number | null {
	return toSafeInteger(
		(BigInt(cents) * BigInt(bps) + BigInt(BPS_DENOMINATOR / 2)) /
			BigInt(BPS_DENOMINATOR),
	);
}

/** floor((a * b) / divisor) for non-negative ints; divisor > 0. */
export function mulDivFloor(a: number, b: number, divisor: number): number {
	return Number((BigInt(a) * BigInt(b)) / BigInt(divisor));
}
