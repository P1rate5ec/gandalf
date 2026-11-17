// Task 15 round 3, EC-17 (the final security check's test gap; a pin of correct code): the
// bound's ceiling. Whatever bound is asked for, no spool append or capture retry waits on the
// injected timer for longer than MAX_IO_BOUND_MS (10,000 ms): `bounded` caps the request. The
// callers ask for the default today, so the cap is observable only at `bounded` itself; removing
// it makes these fail. The end of a call is checked too: every bound it asks for is within it.
import { describe, expect, test } from "vitest";
import {
	bounded,
	IO_BOUND_MS,
	MAX_IO_BOUND_MS,
} from "../../../src/receptionist/io_bound.js";
import { GatedTimer } from "./w2_15r2_support.js";

const never = () => new Promise<never>(() => {});

describe("EC-17: no bound is longer than MAX_IO_BOUND_MS", () => {
	test.each([
		MAX_IO_BOUND_MS + 1,
		60_000,
		30 * 60_000,
		Number.MAX_SAFE_INTEGER,
		Number.POSITIVE_INFINITY,
	])(
		"EC-17a (regression pin): a bound of %d ms asks the timer for at most MAX_IO_BOUND_MS, and the wait ends when it fires",
		async (ms) => {
			const timer = new GatedTimer();
			const waiting = bounded(never(), timer, ms);
			expect(timer.requested).toHaveLength(1);
			expect(timer.requested[0]).toBe(MAX_IO_BOUND_MS);
			timer.fireAll();
			expect(await waiting).toEqual({ done: false });
		},
	);

	test("EC-17b (regression pin): the default bound is the ceiling itself, and a bound within it is kept", async () => {
		expect(IO_BOUND_MS).toBeLessThanOrEqual(MAX_IO_BOUND_MS);
		const timer = new GatedTimer();
		const byDefault = bounded(never(), timer);
		const within = bounded(never(), timer, 2_500);
		expect(timer.requested).toEqual([IO_BOUND_MS, 2_500]);
		timer.fireAll();
		expect(await byDefault).toEqual({ done: false });
		expect(await within).toEqual({ done: false });
	});
});
