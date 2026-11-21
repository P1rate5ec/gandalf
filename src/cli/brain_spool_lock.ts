import { hostname } from "node:os";
import type {
	SpoolStartLock,
	SpoolStartLockResult,
} from "../adapters/spool/start_lock.js";

/*
 * Sweep SB-1: the brain command's step for its spool directory's start-up lock. The lock itself
 * lives in the spool adapter (src/adapters/spool/start_lock.ts); this only calls it and reports:
 * refused, one fixed line on stderr (the caller exits 1 before it listens); taken over from a
 * provably dead holder, one log line; taken, nothing.
 *
 * Another process's details are its pid and host only. The host is printed only when it is
 * another host (fix round 1, review SBR-5: a host name can carry a person's name and lands in a
 * service journal); for `live` it is always this host. The host comes from the lock file, so it
 * is someone else's text: anything but printable ASCII becomes "?" and it is cut to 64
 * characters, so it cannot add a line or a control sequence. The `live` line never tells the
 * operator to stop the pid outright (review SBR-4): without a start marker a reused pid looks
 * alive, so it may be an unrelated process.
 */

type Refused = Extract<SpoolStartLockResult, { status: "refused" }>;

export interface BrainSpoolLockIo {
	stderr(text: string): void;
	readonly logger?: {
		warn(obj: Record<string, unknown>, msg?: string): void;
	};
}

function printable(host: string): string {
	return host.replace(/[^\x21-\x7e]/g, "?").slice(0, 64);
}

/** The one line (with its line break) a refused brain writes to stderr. */
export function spoolStartLockRefusal(
	result: Refused,
	thisHost: string = hostname(),
): string {
	const head = "brain: refusing to start.";
	switch (result.reason) {
		case "live": {
			const pid = result.holder.pid;
			return `${head} The spool directory's start-up lock (brain.lock) names pid ${pid}, a process on this host: a brain holds it, or that pid was reused by another process. Check that pid ${pid} is a brain before stopping it; if it is not a brain, remove brain.lock from the spool directory. Two brains must never share one spool directory (give a second brain a spool directory of its own: SPOOL_DIR).\n`;
		}
		case "unprovable":
			if (result.holder.host === thisHost)
				return `${head} The spool directory's start-up lock is held by pid ${result.holder.pid} in another pid namespace on this host, which cannot be proven stopped from here. Check that no brain uses this spool directory there, then remove brain.lock from the spool directory.\n`;
			return `${head} The spool directory's start-up lock is held by pid ${result.holder.pid} on host ${printable(result.holder.host)}, which cannot be proven stopped from here (another host or pid namespace). Check that no brain uses this spool directory there, then remove brain.lock from the spool directory.\n`;
		case "unreadable":
			return `${head} The spool directory's start-up lock (brain.lock) cannot be read, so its holder cannot be proven stopped. Check that no brain uses this spool directory, then remove brain.lock from the spool directory.\n`;
		case "symlink":
			return `${head} The spool directory's start-up lock (brain.lock) is a symbolic link, which is never followed. Check that no brain uses this spool directory, then remove the link.\n`;
		// Fix round 2, C3 (review SBC-3): the two causes that are not brain.lock itself.
		case "starting": {
			const { pid, host } = result.holder;
			const where =
				host === thisHost ? "on this host" : `on host ${printable(host)}`;
			return `${head} Another brain is starting on this spool directory right now (pid ${pid} ${where} is taking over the spool directory's start-up lock). Two brains must never share one spool directory: give a second brain a spool directory of its own (SPOOL_DIR), or start this one again once that brain has started or stopped. If pid ${pid} ${where} is not a brain, check that no brain is starting on this spool directory, then remove the files named brain.lock.*.break* from the spool directory.\n`;
		}
		case "breaker_files":
			return `${head} Breaker files beside the spool directory's start-up lock block start-up, not brain.lock itself: files named brain.lock.*.break* in the spool directory, left by a brain that stopped while it took the lock over, which cannot be judged or are too many in a row. Check that no brain is starting on this spool directory, then remove the files named brain.lock.*.break* from the spool directory.\n`;
	}
}

/** Takes the lock through the spool adapter; undefined (after one line on stderr) when refused. */
export async function takeBrainSpoolLock(
	spool: { takeStartLock(): Promise<SpoolStartLockResult> },
	io: BrainSpoolLockIo,
): Promise<SpoolStartLock | undefined> {
	const result = await spool.takeStartLock();
	if (result.status === "refused") {
		io.stderr(spoolStartLockRefusal(result));
		return undefined;
	}
	if (result.took_over !== undefined) {
		try {
			io.logger?.warn(
				{
					event: "spool_start_lock_taken_over",
					previous_pid: result.took_over.pid,
				},
				"the spool directory's start-up lock of a stopped brain was taken over",
			);
		} catch {
			// a failing logger never stops the start
		}
	}
	return result.lock;
}
