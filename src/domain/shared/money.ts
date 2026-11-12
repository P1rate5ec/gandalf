/** Money is always integer minor units plus an ISO 4217 currency code. Never a float. */
export type Money = { amount_cents: number; currency: string };

export function assertIntegerCents(amount_cents: number): void {
	if (!Number.isSafeInteger(amount_cents)) {
		throw new RangeError(
			`amount_cents must be a safe integer, got ${amount_cents}`,
		);
	}
}
