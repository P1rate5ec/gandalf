import { expect, test } from "vitest";
import { isStale } from "../../../src/services/office/act_common.js";

/*
 * F-03a, Task 1: every form carries the moment its row last changed; the act compares it whole.
 * Equal milliseconds are fresh; any other number, or a number that is none, is stale.
 */

test("a moment is compared whole: one millisecond either way is stale, so is a number that is none", () => {
	const row = { updatedAt: new Date(1_900_000_000_123) };
	expect(isStale(row, 1_900_000_000_123)).toBe(false);
	for (const seen of [
		1_900_000_000_122,
		1_900_000_000_124,
		Number.NaN,
		0,
		Number.POSITIVE_INFINITY,
		1_900_000_000_123.5,
	])
		expect(isStale(row, seen), String(seen)).toBe(true);
});
