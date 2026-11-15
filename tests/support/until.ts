/**
 * Barriers that wait for a CONDITION, never for an amount of time. A test that must let
 * something happen first waits for the thing itself; the test's own timeout is the only
 * deadline, so a slow machine can make a test slower but never make it fail.
 */

/** Real timers, captured at import, so a test that fakes timers cannot stall the poll. */
const realSetTimeout = globalThis.setTimeout;
const realSetImmediate = globalThis.setImmediate;

/** Resolves once `condition()` is true, checking every few milliseconds. No deadline of its own. */
export async function until(condition: () => boolean): Promise<void> {
	while (!condition()) {
		await new Promise<void>((resolve) => realSetTimeout(resolve, 5));
	}
}

/**
 * Resolves after every promise callback already queued has run (one macrotask turn). It
 * orders work; it does not wait for time: a callback queued on an already settled promise
 * always runs before it, however loaded the machine is.
 */
export function nextMacrotask(): Promise<void> {
	return new Promise<void>((resolve) => realSetImmediate(resolve));
}
