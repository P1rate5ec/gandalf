import type { OutputEvent } from "../../receptionist/types.js";

/**
 * The events of a call's greeting as `LiveCalls.start()` hands them out (moved out of
 * live_calls.ts, review SCR-4). `start()` has already read the greeting's `first` event; this
 * yields it and then the rest.
 *
 * On every path (read to its end, failed, or closed early by a client that went away) it ends
 * in this order:
 * 1. the greeting is closed, so its own clean-up runs and its capture count ends (SBD-1: without
 *    this a start stream closed early left the count up for the life of the process);
 * 2. `onClosed` runs, exactly once: the live calls release the call's turn lock there and stamp
 *    the activity time. It runs after the close, so the lock is never free while the greeting is
 *    still closing, and it runs even when the close fails, so the lock is never held for good.
 */
export async function* greetingEvents(
	first: IteratorResult<OutputEvent>,
	greeting: AsyncIterator<OutputEvent>,
	onClosed: () => void,
): AsyncGenerator<OutputEvent> {
	try {
		let current = first;
		while (current.done !== true) {
			yield current.value;
			current = await greeting.next();
		}
	} finally {
		try {
			await greeting.return?.(undefined);
		} catch {
			// The greeting is being abandoned and its consumer may be gone: a failure to close it has
			// no one to go to, and must not replace the failure (if any) that ended the events. It is
			// swallowed here only, as ndjson.ts does for every turn stream.
		} finally {
			onClosed();
		}
	}
}
