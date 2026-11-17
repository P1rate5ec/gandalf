import { randomUUID } from "node:crypto";
import { stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
	breakDead,
	ownFacts,
	provablyDead,
	readLock,
	tryCreate,
} from "./lock_file.js";
import type { SpoolLockHolder } from "./port.js";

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
 * Sweep SB-1: the holder facts, the writing and the proof of a dead holder moved, unchanged, to
 * lock_file.ts, which the brain's start-up lock (start_lock.ts) shares. A rewrite lock records
 * no start marker, so it is judged by its pid alone, as before.
 */

const LOCK_FILE = "leads.lock";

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

/** The lock, or undefined when another rewriter may be holding it (skip, remove nothing). */
export async function acquireRewriteLock(
	directory: string,
): Promise<RewriteLock | undefined> {
	const path = join(directory, LOCK_FILE);
	const mine = ownFacts(randomUUID());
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
