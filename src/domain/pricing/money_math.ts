/**
 * Integer money arithmetic. Everything is integer cents or integer basis points
 * (1 bp = 0.01%). Products are computed in BigInt so a large price times a large
 * quantity can never silently lose precision; a result comes back only when it is
 * within the money limit, never wrapped or clamped.
 */

export const BPS_DENOMINATOR = 10_000;

/**
 * D-026: the one limit for an amount in minor units, and the one for a quantity. Both
 * equal what the 32-bit integer columns hold (2^31 - 1). Every amount, line total, fee,
 * tax and intermediate product above it is refused before it can reach the database.
 */
export const MAX_AMOUNT_MINOR_UNITS = 2_147_483_647;
export const MAX_QUANTITY = 2_147_483_647;
const MAX_AMOUNT = BigInt(MAX_AMOUNT_MINOR_UNITS);

/** A whole number of minor units from 0 to MAX_AMOUNT_MINOR_UNITS. */
export function isCents(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= 0 &&
		value <= MAX_AMOUNT_MINOR_UNITS
	);
}

/** A whole quantity from 1 to MAX_QUANTITY. */
export function isQuantity(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value > 0 &&
		value <= MAX_QUANTITY
	);
}

/** The value as a number when it is from 0 to the money limit; null otherwise. */
export function toAmount(value: bigint): number | null {
	return value >= 0n && value <= MAX_AMOUNT ? Number(value) : null;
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

/** Exact `a * b`, or null when it passes the money limit. */
export function multiplyCents(a: number, b: number): number | null {
	return toAmount(BigInt(a) * BigInt(b));
}

/** Exact `a + b`, or null when it passes the money limit. */
export function addCents(a: number, b: number): number | null {
	return toAmount(BigInt(a) + BigInt(b));
}

/**
 * The exact sum of amounts already checked, for a report: it may be larger than one amount
 * may be, and below zero. null when a part is unknown or a number cannot hold it exactly.
 */
export function sumMinor(parts: readonly (number | null)[]): number | null {
	let sum = 0n;
	for (const part of parts) {
		if (part === null || !Number.isSafeInteger(part)) return null;
		sum += BigInt(part);
	}
	const value = Number(sum);
	return Number.isSafeInteger(value) ? value : null;
}

/** cents * bps / 10000 rounded up (deposits). null when it passes the money limit. */
export function bpsOfRoundUp(cents: number, bps: number): number | null {
	return toAmount(
		ceilDiv(BigInt(cents) * BigInt(bps), BigInt(BPS_DENOMINATOR)),
	);
}

/** cents * bps / 10000 rounded half up (tax). null when it passes the money limit. */
export function bpsOfRoundHalfUp(cents: number, bps: number): number | null {
	return toAmount(
		(BigInt(cents) * BigInt(bps) + BigInt(BPS_DENOMINATOR / 2)) /
			BigInt(BPS_DENOMINATOR),
	);
}

/** floor((a * b) / divisor) for non-negative ints; divisor > 0. */
export function mulDivFloor(a: number, b: number, divisor: number): number {
	return Number((BigInt(a) * BigInt(b)) / BigInt(divisor));
}
