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
 * Another process's details are its pid and host only. The host comes from the lock file, so it
 * is someone else's text: anything but printable ASCII becomes "?" and it is cut to 64
 * characters, so it cannot add a line or a control sequence.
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
export function spoolStartLockRefusal(result: Refused): string {
	const head = "brain: refusing to start.";
	switch (result.reason) {
		case "live":
			return `${head} Another brain process (pid ${result.holder.pid} on host ${printable(result.holder.host)}) holds the spool directory's start-up lock, and two brains must never share one spool directory. Stop that process, or give this brain a spool directory of its own (SPOOL_DIR).\n`;
		case "unprovable":
			return `${head} The spool directory's start-up lock is held by pid ${result.holder.pid} on host ${printable(result.holder.host)}, which cannot be proven stopped from here (another host or pid namespace). Check that no brain uses this spool directory there, then remove brain.lock from the spool directory.\n`;
		case "unreadable":
			return `${head} The spool directory's start-up lock (brain.lock) cannot be read, so its holder cannot be proven stopped. Check that no brain uses this spool directory, then remove brain.lock from the spool directory.\n`;
		case "symlink":
			return `${head} The spool directory's start-up lock (brain.lock) is a symbolic link, which is never followed. Check that no brain uses this spool directory, then remove the link.\n`;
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
