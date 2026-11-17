import { randomUUID } from "node:crypto";
import { readlinkSync } from "node:fs";
import { link, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { SpoolLockHolder } from "./port.js";
import { FILE_MODE } from "./sidecars.js";

/*
 * Task 13c (R13C-1, OP-3b): the lock between spool REWRITERS (compaction and purge). Appends
 * never take it: a live call's spool write never waits on a command-line rewrite.
 *
 * - Taking it: the holder's pid, host and a random token are written to a file of its own,
 *   then hard-linked to `leads.lock` (link fails when the lock exists), so the lock is never
 *   seen half written.
 * - A rewriter that meets a lock whose holder may be alive SKIPS (it removes nothing; the next
 *   run tries again). Age never matters: a stalled holder is still a holder.
 * - Only a provably dead holder's lock is broken: same host, the same pid-namespace identity
 *   (round 2, OR-6: on Linux the link /proc/self/ns/pid; none where the system has no pid
 *   namespaces), and its pid reported gone (ESRCH). A lock from another host or namespace, one
 *   that names a namespace where this system has none (or none where it has one), an
 *   unreadable lock, or a pid that exists (even if it was reused) is never broken; a person
 *   must look (docs/runbooks/operations.md). Replay still reads what a held file keeps
 *   (held_tails.ts), so a lock left this way strands no record.
 * - Breaking moves the lock aside (rename) and checks it moved the dead holder's lock; if a
 *   live lock was moved instead (a race with another breaker), it is linked back.
 * - The holder checks it still holds the lock right before its commit (the rename).
 */

const LOCK_FILE = "leads.lock";

const lockSchema = z.object({
	pid: z.number().int().positive(),
	host: z.string(),
	token: z.uuid(),
	pid_namespace: z.string().optional(),
});
type LockContent = z.infer<typeof lockSchema>;

/** This process's pid-namespace identity, or undefined where the system provides none. */
function pidNamespace(): string | undefined {
	if (process.platform !== "linux") return undefined;
	try {
		return readlinkSync("/proc/self/ns/pid");
	} catch {
		return undefined;
	}
}

/**
 * What the operator is told about the lock's holder (no caller data): `readable` false when
 * its contents could not be read (host and pid unknown); `taken_at` is the lock file's
 * modification time.
 */
export type RewriteLockHolder = SpoolLockHolder;

export interface RewriteLock {
	readonly token: string;
	readonly path: string;
}

async function readLock(
	path: string,
): Promise<LockContent | "missing" | "unreadable"> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
		throw error;
	}
	try {
		return lockSchema.parse(JSON.parse(text));
	} catch {
		return "unreadable";
	}
}

/** Provably dead: this host, this pid namespace, not this process, and the pid is gone (ESRCH). */
function provablyDead(holder: LockContent): boolean {
	if (holder.host !== hostname() || holder.pid === process.pid) return false;
	if (holder.pid_namespace !== pidNamespace()) return false;
	try {
		process.kill(holder.pid, 0);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH";
	}
}

async function tryCreate(path: string, lock: LockContent): Promise<boolean> {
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
async function breakDead(
	path: string,
	dead: LockContent,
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

/** The lock, or undefined when another rewriter may be holding it (skip, remove nothing). */
export async function acquireRewriteLock(
	directory: string,
): Promise<RewriteLock | undefined> {
	const path = join(directory, LOCK_FILE);
	const namespace = pidNamespace();
	const mine: LockContent = {
		pid: process.pid,
		host: hostname(),
		token: randomUUID(),
		...(namespace === undefined ? {} : { pid_namespace: namespace }),
	};
	for (let attempt = 0; attempt < 3; attempt++) {
		if (await tryCreate(path, mine)) return { token: mine.token, path };
		const holder = await readLock(path);
		if (holder === "missing") continue;
		if (holder === "unreadable" || !provablyDead(holder)) return undefined;
		if (!(await breakDead(path, holder, mine.token))) return undefined;
	}
	return undefined;
}

/** True while `lock` is still the lock on disk (checked right before a commit). */
export async function holdsRewriteLock(lock: RewriteLock): Promise<boolean> {
	const current = await readLock(lock.path);
	return typeof current !== "string" && current.token === lock.token;
}

export async function releaseRewriteLock(lock: RewriteLock): Promise<void> {
	if (await holdsRewriteLock(lock))
		await unlink(lock.path).catch(() => undefined);
}

/** The rewrite lock's holder as far as it can be read, or undefined when there is no lock. */
export async function lockHolder(
	directory: string,
): Promise<RewriteLockHolder | undefined> {
	const path = join(directory, LOCK_FILE);
	const holder = await readLock(path);
	if (holder === "missing") return undefined;
	const taken_at = await stat(path).then(
		(s) => s.mtime,
		() => undefined,
	);
	const when = taken_at === undefined ? {} : { taken_at };
	if (holder === "unreadable") return { readable: false, ...when };
	return { readable: true, host: holder.host, pid: holder.pid, ...when };
}
