import { readFileSync, readlinkSync } from "node:fs";
import { link, lstat, open, readFile, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { z } from "zod";
import { FILE_MODE } from "./sidecars.js";

/*
 * The spool's lock files (the rewriters' lock, rewrite_lock.ts; the brain's start-up lock,
 * start_lock.ts): who holds one, how it is written, and the one proof that its holder is dead.
 *
 * - Holder facts: pid, host, a random token, the pid-namespace identity where the system has
 *   one (Linux: the link /proc/self/ns/pid), and, on the start-up lock, a start marker of the
 *   process where the system provides one (Linux: the boot id and the process's start time).
 * - Written whole: the facts go to a file of the taker's own (exclusive create, 0600, fsync),
 *   which is then hard-linked to the lock's name; the link fails when anything exists there (a
 *   symbolic link included, which is never followed), so a lock is never seen half written.
 * - Provably dead: the same host, the same pid-namespace identity, and either the pid gone
 *   (ESRCH) or, when the lock records a start marker and that pid's marker can be read now, a
 *   different marker (the pid is another process now). Anything else is never broken.
 * - Breaking is serialised (fix round 1, review SBR-1: renaming the lock aside could move a live
 *   lock that another breaker had just made, and a third taker then took the empty path). A
 *   breaker first takes an exclusive breaker file, written like a lock, named for the dead lock:
 *   `<lock>.<dead token>.break`. Only its holder re-reads the lock, checks it still carries the
 *   dead holder's token, and removes it. Nothing ever renames a lock or removes one it has not
 *   just verified under its breaker file. A breaker file that exists means another breaker is at
 *   work: contended, never waited for. One whose own holder is provably dead (a breaker that
 *   crashed) is passed over by one more level, `<that breaker file>.<its holder's token>`, at most
 *   BREAKER_LEVELS levels in all; the files are created only, never replaced, so at most one
 *   process holds the newest level. A breaker that crashes after removing the lock leaves its file;
 *   it names a lock that is gone, so it blocks nothing (it stays, with no caller data, until removed).
 * - Fix round 2, C2 (the round-1 check's SBC-2: one read error let two takers hold the lock): the
 *   breaker removes the stale files it passed over only when its outcome is `broken` (the dead lock
 *   is gone, so they guard nothing); on any other outcome and on a throw it removes only its own
 *   file, so a taker that read a passed-over file earlier can never hold a level again beside a
 *   fresh taker. A read of the lock that fails with anything but "not there" (or finds no regular
 *   file) is `unreadable`, never `changed`: nothing is removed.
 */

export const holderSchema = z.object({
	pid: z.number().int().positive(),
	host: z.string(),
	token: z.uuid(),
	pid_namespace: z.string().optional(),
	start_marker: z.string().optional(),
});
export type HolderFacts = z.infer<typeof holderSchema>;

/** Reads a process's start marker, or undefined when it cannot be read. */
export type StartMarkerReader = (pid: number) => string | undefined;

/** This process's pid-namespace identity, or undefined where the system provides none. */
export function pidNamespace(): string | undefined {
	if (process.platform !== "linux") return undefined;
	try {
		return readlinkSync("/proc/self/ns/pid");
	} catch {
		return undefined;
	}
}

/**
 * Field 22 (starttime) of a /proc/<pid>/stat line. The command name (field 2) is in parentheses
 * and may itself hold spaces and parentheses, so the fields are counted after the LAST ')'.
 */
export function parseProcStatStartTime(line: string): string | undefined {
	const close = line.lastIndexOf(")");
	if (close < 0) return undefined;
	const fields = line
		.slice(close + 1)
		.trim()
		.split(/\s+/);
	// fields[0] is field 3 (state), so field 22 is fields[19].
	const start = fields[19];
	return start !== undefined && /^\d+$/.test(start) ? start : undefined;
}

/**
 * Linux: "<boot id>:<start time in clock ticks>" of `pid`, which no other process (and no
 * process of an earlier boot) shares. Undefined elsewhere and whenever it cannot be read.
 */
export function processStartMarker(pid: number): string | undefined {
	if (process.platform !== "linux") return undefined;
	try {
		const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
		const start = parseProcStatStartTime(
			readFileSync(`/proc/${pid}/stat`, "utf8"),
		);
		return boot === "" || start === undefined ? undefined : `${boot}:${start}`;
	} catch {
		return undefined;
	}
}

/** The holder facts of this process, with a fresh random token. */
export function ownFacts(
	token: string,
	options: { start_marker?: string | undefined } = {},
): HolderFacts {
	const namespace = pidNamespace();
	return {
		pid: process.pid,
		host: hostname(),
		token,
		...(namespace === undefined ? {} : { pid_namespace: namespace }),
		...(options.start_marker === undefined
			? {}
			: { start_marker: options.start_marker }),
	};
}

/** True when `holder` is on this host and in this process's pid namespace. */
export function sameHostAndNamespace(holder: HolderFacts): boolean {
	return holder.host === hostname() && holder.pid_namespace === pidNamespace();
}

/** Provably dead (see above). A lock that records no start marker is judged by its pid alone. */
export function provablyDead(
	holder: HolderFacts,
	markerOf: StartMarkerReader = processStartMarker,
): boolean {
	if (!sameHostAndNamespace(holder)) return false;
	if (holder.start_marker !== undefined) {
		const now = markerOf(holder.pid);
		if (now !== undefined && now !== holder.start_marker) return true;
	}
	if (holder.pid === process.pid) return false;
	try {
		process.kill(holder.pid, 0);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH";
	}
}

export async function readLock(
	path: string,
): Promise<HolderFacts | "missing" | "unreadable"> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
		throw error;
	}
	try {
		return holderSchema.parse(JSON.parse(text));
	} catch {
		return "unreadable";
	}
}

/** Writes `lock` whole at `path`; false when something is already there. */
export async function tryCreate(
	path: string,
	lock: HolderFacts,
): Promise<boolean> {
	const staged = `${path}.${lock.token}.new`;
	// Exclusive: a file or link already at the staged name is refused, never followed or removed.
	const handle = await open(staged, "wx", FILE_MODE);
	try {
		try {
			await handle.writeFile(JSON.stringify(lock), "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		await link(staged, path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	} finally {
		// Review SBR-6: also after a failed write, the staged file of this taker never stays.
		await unlink(staged).catch(() => undefined);
	}
}

/** A lock or breaker file read only when it is a regular file (a link is never followed). */
export async function readRegular(
	path: string,
): Promise<HolderFacts | "missing" | "unreadable"> {
	try {
		const info = await lstat(path);
		if (!info.isFile()) return "unreadable";
		return await readLock(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
		return "unreadable";
	}
}

/** How many breaker files may stand in a row (each one's holder dead) before a break refuses. */
export const BREAKER_LEVELS = 3;

/**
 * What breaking a dead holder's lock came to: `broken`, the dead holder's lock is gone (removed
 * here, or already); `changed`, the lock is no longer the dead holder's (another taker got there
 * first: look again); `contended`, another breaker is at work (`breaker`: its holder, not
 * provably dead): refuse, never wait; `blocked`, breaker files that cannot be judged, or too many
 * crashed breakers in a row (round 2, C3): refuse; `unreadable`, the lock itself could not be read
 * under the breaker file, or is not a regular file (C2): refuse, nothing removed.
 */
export type BreakOutcome =
	| { kind: "broken" }
	| { kind: "changed" }
	| { kind: "contended"; breaker: HolderFacts }
	| { kind: "blocked" }
	| { kind: "unreadable" };

/** Removes the dead holder's lock at `path` under an exclusive breaker file (see above). */
export async function breakDead(
	path: string,
	dead: HolderFacts,
	mine: HolderFacts,
	markerOf: StartMarkerReader = processStartMarker,
): Promise<BreakOutcome> {
	const passed: string[] = [];
	let name = `${path}.${dead.token}.break`;
	for (let level = 0; level < BREAKER_LEVELS; level++) {
		if (await tryCreate(name, mine)) {
			let outcome: BreakOutcome | undefined;
			try {
				outcome = await removeIfStill(path, dead.token);
				return outcome;
			} finally {
				// C2: the passed-over files only once the dead lock is gone; else only its own.
				const done = outcome?.kind === "broken" ? [...passed, name] : [name];
				for (const file of done) await unlink(file).catch(() => undefined);
			}
		}
		const breaker = await readRegular(name);
		if (breaker === "missing") return { kind: "changed" };
		if (breaker === "unreadable") return { kind: "blocked" };
		if (!provablyDead(breaker, markerOf)) return { kind: "contended", breaker };
		passed.push(name);
		name = `${name}.${breaker.token}`;
	}
	return { kind: "blocked" };
}

/** Under the breaker file: removes the lock only while it still carries `token`. */
async function removeIfStill(
	path: string,
	token: string,
): Promise<BreakOutcome> {
	const current = await readRegular(path);
	if (current === "missing") return { kind: "broken" };
	if (current === "unreadable") return { kind: "unreadable" }; // C2: never "changed"
	if (current.token !== token) return { kind: "changed" };
	try {
		await unlink(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	return { kind: "broken" };
}
