import type { Logger } from "pino";
import type { LeadSpool } from "../../adapters/spool/port.js";
import {
	IO_BOUND_MS,
	type IoTimer,
	realIoTimer,
} from "../../receptionist/io_bound.js";
import type { CaptureProbe } from "./capture_work.js";

export { CaptureWork } from "./capture_work.js";

/*
 * Sweep SB-1, fix round 1 (review SBR-2), fix round 2 (C1, the check's SBC-1): the brain's spool
 * start-up lock is released only when nothing of this process can still write to the spool, or
 * not at all. Nothing ever refuses a spool write (invariant 7: a late line may land after the
 * release window; a lead's words must never be lost; round 1's seal lost them and is removed).
 *
 * A capture try that lost its bound at shutdown keeps running (io_bound.ts): its inner attempt
 * may still reach the spool after the app has closed everything else. So the lock is released
 * only when, at one synchronous check, (a) the spool has no write queued or running
 * (`spool.writing()`) AND (b) no capture work of this process is outstanding upstream of the
 * spool (`capture_work`, capture_work.ts: keeper tries, session queue items, ends, sweeps, the
 * sessions' own work). Until then it waits for both together (`spool.idle()` and
 * `capture_work.quiet()`, then checks again), under the one bound of the I/O timer (`io_timer`,
 * the bound endAll's capture tries use; a real timer by default). When the bound passes first the
 * lock is KEPT: it stays on disk, the next start on this host takes it over once this process is
 * gone, one log line with no caller data says so, and the late write still lands. When the app
 * cannot tell (no capture work given, or a spool without idle/writing) the lock is kept the same
 * way: fail closed on the lock, never on the words.
 *
 * Used by the app's close (last, after the owner alerts) and by `pnpm brain`'s failed start
 * (with the same capture work the app was given).
 */

export interface SpoolLockParts {
	readonly spool: LeadSpool;
	readonly spool_lock?: { release(): Promise<void> } | undefined;
	readonly io_timer?: IoTimer | undefined;
	readonly capture_work?: CaptureProbe | undefined;
}

export async function releaseAfterLastWrite(
	parts: SpoolLockParts,
	logger?: Pick<Logger, "warn">,
): Promise<void> {
	const { spool, spool_lock: lock, capture_work: work } = parts;
	if (lock === undefined) return;
	const { idle, writing } = spool;
	if (idle !== undefined && writing !== undefined && work !== undefined) {
		const timer = parts.io_timer ?? realIoTimer;
		let bound: Promise<"bound"> | undefined; // asked for once, when a wait is needed
		for (;;) {
			// The one synchronous check: nothing between it and the release's start.
			if (!writing.call(spool) && !work.busy()) {
				await lock.release();
				return;
			}
			bound ??= timer.after(IO_BOUND_MS).then(() => "bound" as const);
			const first = await Promise.race([
				Promise.all([idle.call(spool), work.quiet()]).then(
					() => "quiet" as const,
				),
				bound,
			]);
			if (first === "bound") break;
		}
	}
	try {
		logger?.warn(
			{ event: "spool_start_lock_kept" },
			"a spool write of this process could still be on its way at close; the spool directory's start-up lock is kept, and the next start on this host takes it over once this process has stopped",
		);
	} catch {
		// a failing logger never stops the close
	}
}
