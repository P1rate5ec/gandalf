import type { Logger } from "pino";
import type { LeadSpool } from "../../adapters/spool/port.js";
import {
	IO_BOUND_MS,
	type IoTimer,
	realIoTimer,
} from "../../receptionist/io_bound.js";

/*
 * Sweep SB-1, fix round 1 (review SBR-2): the brain's spool start-up lock is released only after
 * this process's last spool write has landed, or not at all.
 *
 * A capture try that lost its bound at shutdown keeps running (io_bound.ts), so a spool write can
 * still be in flight when the app has closed everything else. The release therefore waits until
 * the spool has no write queued or running and seals it in the same step (sealWrites: every later
 * write is refused, so none can land after the release), then releases. The wait is bounded by
 * the I/O timer (`io_timer`, the bound endAll's capture tries use; a real timer by default). When
 * the bound passes first, the lock is NOT released: it stays on disk, the next start on this host
 * takes it over once this process is gone, and one log line with no caller data says so. A spool
 * that cannot say when its writes have landed (no idle/sealWrites) keeps the lock the same way.
 *
 * Used by the app's close (last, after the owner alerts) and by `pnpm brain`'s failed start.
 */

export interface SpoolLockParts {
	readonly spool: LeadSpool;
	readonly spool_lock?: { release(): Promise<void> } | undefined;
	readonly io_timer?: IoTimer | undefined;
}

export async function releaseAfterLastWrite(
	parts: SpoolLockParts,
	logger?: Pick<Logger, "warn">,
): Promise<void> {
	const { spool, spool_lock: lock } = parts;
	if (lock === undefined) return;
	if (spool.idle !== undefined && spool.sealWrites !== undefined) {
		const timer = parts.io_timer ?? realIoTimer;
		const bound = timer.after(IO_BOUND_MS).then(() => "bound" as const);
		for (;;) {
			const first = await Promise.race([
				spool.idle().then(() => "idle" as const),
				bound,
			]);
			if (first === "bound") break;
			// A write queued after idle() resolved makes this false: wait for it too.
			if (spool.sealWrites()) {
				await lock.release();
				return;
			}
		}
	}
	try {
		logger?.warn(
			{ event: "spool_start_lock_kept" },
			"a spool write of this process had not landed at close; the spool directory's start-up lock is kept, and the next start on this host takes it over once this process has stopped",
		);
	} catch {
		// a failing logger never stops the close
	}
}
