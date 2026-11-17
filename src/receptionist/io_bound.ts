/*
 * Task 15 round 2 (security re-review ER-1): nothing at the end of a call waits without limit on
 * spool input or output. Every spool append and every capture retry races an injected timer
 * (`IoTimer`, on CallSessionDeps and BrainAppDeps); the default is a real timer that never keeps
 * the process alive. A write that loses the race is not cancelled: it may still land later, which
 * is harmless (every record of a call carries its one spool_id, and the replay applies the newest
 * attempt once); the caller decides what a late landing means (finalize.ts).
 */

/** An injected timer: `after(ms)` settles once `ms` have passed (or when a test fires it). */
export interface IoTimer {
	after(ms: number): Promise<void>;
}

/** The largest bound any spool append or capture retry may ask the timer for. */
export const MAX_IO_BOUND_MS = 10_000;
/** The bound used: a spool append is a local file write; ten seconds means it is stuck. */
export const IO_BOUND_MS = MAX_IO_BOUND_MS;

/** The real timer (unref'd: a pending bound never keeps the process alive). */
export const realIoTimer: IoTimer = {
	after(ms: number): Promise<void> {
		return new Promise<void>((resolve) => {
			const handle = setTimeout(resolve, ms);
			handle.unref?.();
		});
	},
};

export type BoundedResult<T> = { done: true; value: T } | { done: false };

/**
 * `work`, or `{ done: false }` once the timer fires first. A rejection of `work` before the bound
 * is thrown; one after it is swallowed (nobody waits for it any more).
 */
export async function bounded<T>(
	work: Promise<T>,
	timer: IoTimer,
	ms: number = IO_BOUND_MS,
): Promise<BoundedResult<T>> {
	const limit = Math.min(Math.max(1, ms), MAX_IO_BOUND_MS);
	const settled = work.then(
		(value) => ({ kind: "value" as const, value }),
		(error: unknown) => ({ kind: "error" as const, error }),
	);
	const outcome = await Promise.race([
		settled,
		timer.after(limit).then(() => ({ kind: "timeout" as const })),
	]);
	if (outcome.kind === "timeout") return { done: false };
	if (outcome.kind === "error") throw outcome.error;
	return { done: true, value: outcome.value };
}
