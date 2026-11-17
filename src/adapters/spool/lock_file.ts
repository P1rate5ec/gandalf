import { readFileSync, readlinkSync } from "node:fs";
import { link, open, readFile, rename, unlink } from "node:fs/promises";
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
 * - Breaking moves the lock aside (rename) and checks it moved the dead holder's lock; if a live
 *   lock was moved instead (a race with another breaker), it is linked back.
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
	const handle = await open(staged, "wx", FILE_MODE);
	try {
		await handle.writeFile(JSON.stringify(lock), "utf8");
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		await link(staged, path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	} finally {
		await unlink(staged).catch(() => undefined);
	}
}

/** Moves a dead holder's lock away; true when it was that lock (and is gone). */
export async function breakDead(
	path: string,
	dead: HolderFacts,
	token: string,
): Promise<boolean> {
	const aside = `${path}.${token}.broken`;
	try {
		await rename(path, aside);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
		throw error;
	}
	const moved = await readLock(aside);
	if (typeof moved !== "string" && moved.token === dead.token) {
		await unlink(aside).catch(() => undefined);
		return true;
	}
	// Another breaker replaced the dead lock first: put the live one back.
	await link(aside, path).catch(() => undefined);
	await unlink(aside).catch(() => undefined);
	return false;
}
