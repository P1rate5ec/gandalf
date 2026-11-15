import { expect } from "vitest";

/**
 * Assertion helpers that fail the test, then narrow. They replace `if (!r.ok) expect(...)`,
 * which passes silently when the branch is not taken: the discriminant is asserted first,
 * unconditionally, and the narrowed value is returned for the assertions that follow.
 */

/** Asserts `result.ok` is true and returns the result narrowed to its success side. */
export function expectOk<R extends { ok: boolean }>(
	result: R,
	label?: string,
): Extract<R, { ok: true }> {
	expect(result.ok, label).toBe(true);
	return result as Extract<R, { ok: true }>;
}

/** Asserts `result.ok` is false and returns the result narrowed to its failure side. */
export function expectErr<R extends { ok: boolean }>(
	result: R,
	label?: string,
): Extract<R, { ok: false }> {
	expect(result.ok, label).toBe(false);
	return result as Extract<R, { ok: false }>;
}

/**
 * Asserts a value is neither undefined nor null and returns it. Use it where `row?.field`
 * would turn a missing row into `undefined`, which `.not.toBeNull()` or `.not.toBe(x)` accept.
 */
export function expectPresent<T>(value: T, label?: string): NonNullable<T> {
	expect(value, label).not.toBeUndefined();
	expect(value, label).not.toBeNull();
	return value as NonNullable<T>;
}
