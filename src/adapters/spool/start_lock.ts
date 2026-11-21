import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
	BREAKER_LEVELS,
	type BreakOutcome,
	breakDead,
	type HolderFacts,
	ownFacts,
	processStartMarker,
	provablyDead,
	readLock,
	readRegular,
	type StartMarkerReader,
	sameHostAndNamespace,
	tryCreate,
} from "./lock_file.js";
import { DIR_MODE } from "./sidecars.js";

/*
 * Sweep SB-1: the brain's exclusive start-up lock on its spool directory. Two brain processes
 * appending to one spool directory interleaved lines under load, so a brain takes `brain.lock`
 * there before it listens, and a second brain on the same directory is refused.
 *
 * - Taken whole and exclusively (lock_file.ts: a staged file hard-linked to the name), holding
 *   the holder facts the rewrite lock uses plus this process's start marker where the system
 *   provides one.
 * - A lock already there is taken over only when its holder is provably dead (lock_file.ts, the
 *   rewrite lock's proof), and only through lock_file.ts's serialised break (fix round 1, review
 *   SBR-1: exactly one brain ever holds the lock, also when several find a dead holder at once);
 *   the caller is told the old pid, for one log line. Another taker breaking the same dead lock
 *   right now is refused as `starting` (fix round 2, C3: another brain is starting on this
 *   directory now; its breaker's pid and host), breaker files that cannot be judged or too many
 *   crashed breakers in a row as `breaker_files` (they block, not brain.lock), a lock that cannot
 *   be read under the breaker file as `unreadable` or `symlink`; none is waited for. Otherwise refused:
 *   `live` (this host and namespace, the pid alive), `unprovable` (another host or namespace),
 *   `unreadable` (contents or file type that cannot be read as a lock), `symlink` (a symbolic
 *   link at the lock path: never followed, never removed). Nothing is ever broken on refusal.
 * - Released only by its holder: release reads the lock and removes it only when it is a regular
 *   file naming this lock's token. It holds no file handle and no timer, so it never keeps the
 *   event loop open.
 * - Offline commands do not take it (spool:replay, retention:purge): they work beside a running
 *   brain exactly as before.
 */

export const START_LOCK_FILE = "brain.lock";

export interface SpoolStartLock {
	readonly path: string;
	readonly token: string;
	/** Removes the lock when it is still this one; does nothing otherwise. Never throws. */
	release(): Promise<void>;
}

export type SpoolStartLockResult =
	| { status: "held"; lock: SpoolStartLock; took_over?: { pid: number } }
	| {
			status: "refused";
			reason: "live" | "unprovable" | "starting";
			holder: { pid: number; host: string };
	  }
	| { status: "refused"; reason: "unreadable" | "symlink" | "breaker_files" };

export interface SpoolStartLockOptions {
	/** How a process's start marker is read; the system's own by default (tests inject one). */
	readonly startMarkerOf?: StartMarkerReader;
}

type Found =
	| { kind: "missing" }
	| { kind: "symlink" }
	| { kind: "unreadable" }
	| { kind: "lock"; holder: HolderFacts };

async function inspect(path: string): Promise<Found> {
	let isLink: boolean;
	let isFile: boolean;
	try {
		const info = await lstat(path);
		isLink = info.isSymbolicLink();
		isFile = info.isFile();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			return { kind: "missing" };
		return { kind: "unreadable" };
	}
	if (isLink) return { kind: "symlink" };
	if (!isFile) return { kind: "unreadable" };
	try {
		const holder = await readLock(path);
		if (holder === "missing") return { kind: "missing" };
		if (holder === "unreadable") return { kind: "unreadable" };
		return { kind: "lock", holder };
	} catch {
		return { kind: "unreadable" };
	}
}

function heldLock(path: string, token: string): SpoolStartLock {
	let released = false;
	return {
		path,
		token,
		async release() {
			if (released) return;
			released = true;
			try {
				const found = await inspect(path);
				if (found.kind === "lock" && found.holder.token === token)
					await unlink(path);
			} catch {
				// a lock that cannot be removed stays; the next start proves its holder dead
			}
		},
	};
}

/** A break that did not end in `broken` or `changed`: refused, never waited for (C2, C3). */
async function refusedBreak(
	path: string,
	outcome: Exclude<BreakOutcome, { kind: "broken" | "changed" }>,
): Promise<SpoolStartLockResult> {
	if (outcome.kind === "blocked")
		return { status: "refused", reason: "breaker_files" };
	if (outcome.kind === "unreadable") {
		const found = await inspect(path); // C5: a link put there is named as such
		return {
			status: "refused",
			reason: found.kind === "symlink" ? "symlink" : "unreadable",
		};
	}
	const { pid, host } = outcome.breaker;
	return { status: "refused", reason: "starting", holder: { pid, host } };
}

/** Takes the start-up lock of `directory` (created when missing), or says why not. */
export async function takeSpoolStartLock(
	directory: string,
	options: SpoolStartLockOptions = {},
): Promise<SpoolStartLockResult> {
	const markerOf = options.startMarkerOf ?? processStartMarker;
	await mkdir(directory, { recursive: true, mode: DIR_MODE });
	const path = join(directory, START_LOCK_FILE);
	const mine = ownFacts(randomUUID(), {
		start_marker: markerOf(process.pid),
	});
	let tookOver: number | undefined;
	const taken = (): SpoolStartLockResult => {
		const lock = heldLock(path, mine.token);
		return tookOver === undefined
			? { status: "held", lock }
			: { status: "held", lock, took_over: { pid: tookOver } };
	};
	for (let attempt = 0; attempt < 3; attempt++) {
		if (await tryCreate(path, mine)) return taken();
		const found = await inspect(path);
		if (found.kind === "missing") continue;
		if (found.kind === "symlink" || found.kind === "unreadable")
			return { status: "refused", reason: found.kind };
		const { holder } = found;
		if (!provablyDead(holder, markerOf)) {
			const reason = sameHostAndNamespace(holder) ? "live" : "unprovable";
			return {
				status: "refused",
				reason,
				holder: { pid: holder.pid, host: holder.host },
			};
		}
		const outcome = await breakDead(path, holder, mine, markerOf);
		if (outcome.kind === "broken") tookOver = holder.pid;
		else if (outcome.kind !== "changed") return refusedBreak(path, outcome);
	}
	if (await tryCreate(path, mine)) return taken();
	// Still contended after three rounds: whoever holds it now is treated as live.
	const last = await inspect(path);
	if (last.kind === "lock")
		return {
			status: "refused",
			reason: sameHostAndNamespace(last.holder) ? "live" : "unprovable",
			holder: { pid: last.holder.pid, host: last.holder.host },
		};
	// A lock that kept vanishing and reappearing is refused, never guessed at.
	return {
		status: "refused",
		reason: last.kind === "symlink" ? "symlink" : "unreadable",
	};
}

/** What a start on this directory would be told now, and how many breaker files stand there. */
export type StartLockInspection = (
	| { start: "free" }
	| { start: "takeover" }
	| {
			start: "refused";
			reason:
				| "live"
				| "unprovable"
				| "starting"
				| "breaker_files"
				| "unreadable"
				| "symlink";
	  }
) & {
	breaker_files: number;
	/** The pid the lock names, when the refusal is `live` (review DR2-20: said to the operator). */
	holder_pid?: number;
};

/** `brain.lock.<token>.break` and its further levels (lock_file.ts). */
const isBreakerFile = (name: string): boolean =>
	name.startsWith(`${START_LOCK_FILE}.`) &&
	name
		.slice(START_LOCK_FILE.length + 1)
		.split(".")
		.includes("break");

async function countBreakerFiles(directory: string): Promise<number> {
	try {
		return (await readdir(directory)).filter(isBreakerFile).length;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
		throw error;
	}
}

/**
 * Review DR2-4: what `takeSpoolStartLock` would answer for `directory` right now, found by
 * reading only. Nothing is created, taken, broken or removed, and a missing directory stays
 * missing. It follows the take's own steps: the lock's `inspect`, the proof of a dead holder,
 * and for a dead holder the breaker chain `breakDead` would walk (a level that is free means
 * the break goes through). An answer of `free` or `takeover` is not a promise: another process
 * can change the directory before a real start.
 */
export async function inspectStartLock(
	directory: string,
	options: SpoolStartLockOptions = {},
): Promise<StartLockInspection> {
	const markerOf = options.startMarkerOf ?? processStartMarker;
	const breaker_files = await countBreakerFiles(directory);
	const path = join(directory, START_LOCK_FILE);
	const found = await inspect(path);
	if (found.kind === "missing") return { start: "free", breaker_files };
	if (found.kind === "symlink" || found.kind === "unreadable")
		return { start: "refused", reason: found.kind, breaker_files };
	const { holder } = found;
	if (!provablyDead(holder, markerOf))
		return sameHostAndNamespace(holder)
			? {
					start: "refused",
					reason: "live",
					breaker_files,
					holder_pid: holder.pid,
				}
			: { start: "refused", reason: "unprovable", breaker_files };
	let name = `${path}.${holder.token}.break`;
	for (let level = 0; level < BREAKER_LEVELS; level++) {
		const breaker = await readRegular(name);
		if (breaker === "missing") return { start: "takeover", breaker_files };
		if (breaker === "unreadable")
			return { start: "refused", reason: "breaker_files", breaker_files };
		if (!provablyDead(breaker, markerOf))
			return { start: "refused", reason: "starting", breaker_files };
		name = `${name}.${breaker.token}`;
	}
	return { start: "refused", reason: "breaker_files", breaker_files };
}
