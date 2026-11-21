import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import {
	provablyDead,
	readRegular,
	sameHostAndNamespace,
} from "../adapters/spool/lock_file.js";
import { START_LOCK_FILE } from "../adapters/spool/start_lock.js";
import { loadDatabaseLimits } from "../config/env.js";
import { createDatabase, type Database } from "../db/client.js";
import type {
	PendingFacts,
	SpoolDirectoryFacts,
	SpoolLockState,
} from "../services/doctor/checks_spool.js";
import { GATE_RUNS_PATH } from "./ci_local.js";

/*
 * `pnpm doctor`: the reads the command makes outside the database. Every one is read-only:
 * `stat`, `access`, `readdir` and `readFile` on the spool directory and the gate record, one
 * `git rev-parse` without a shell, and a PostgreSQL connection that is only read from. Nothing
 * here creates a directory, takes a lock, writes a file or opens the embedded database.
 */

const isMissing = (error: unknown): boolean =>
	(error as NodeJS.ErrnoException).code === "ENOENT";

/** Does the directory exist, and do its permission bits let this user read, write and enter it? */
export async function spoolDirectoryFacts(
	directory: string,
): Promise<SpoolDirectoryFacts> {
	let isDirectory: boolean;
	try {
		isDirectory = (await stat(directory)).isDirectory();
	} catch (error) {
		if (isMissing(error)) return { kind: "missing" };
		throw error;
	}
	if (!isDirectory) return { kind: "not_a_directory" };
	// access(2) answers from the permission bits; it writes nothing.
	const usable = await access(
		directory,
		constants.R_OK | constants.W_OK | constants.X_OK,
	).then(
		() => true,
		() => false,
	);
	return { kind: "directory", usable };
}

/**
 * `brain.lock` read as the brain's own start reads it, without taking it: the lock module's
 * read (`readRegular`: a regular file only, a link is never followed) and its two judgements,
 * in the order `takeSpoolStartLock` applies them (src/adapters/spool/start_lock.ts).
 */
export async function spoolLockState(
	directory: string,
): Promise<SpoolLockState> {
	const holder = await readRegular(join(directory, START_LOCK_FILE));
	if (holder === "missing") return "absent";
	if (holder === "unreadable") return "unreadable";
	if (provablyDead(holder)) return "dead";
	return sameHostAndNamespace(holder) ? "live" : "unprovable";
}

/** `brain.lock.<token>.break` and its further levels (src/adapters/spool/lock_file.ts). */
const BREAKER_FILE = new RegExp(
	`^${START_LOCK_FILE.replace(".", "\\.")}\\..+\\.break(\\..+)?$`,
);

export async function breakerFileCount(directory: string): Promise<number> {
	try {
		const names = await readdir(directory);
		return names.filter((name) => BREAKER_FILE.test(name)).length;
	} catch (error) {
		if (isMissing(error)) return 0;
		throw error;
	}
}

/** The records replay would import now, counted with the spool's own read (it reads only). */
export async function pendingSpool(directory: string): Promise<PendingFacts> {
	const pending = await new FileLeadSpool(directory).readPending();
	return {
		records: pending.records.length,
		corrupt_lines: pending.corrupt_lines.length,
	};
}

/** The gate record file's text; undefined when there is none. */
export async function readGateRuns(
	repoRoot: string,
): Promise<string | undefined> {
	try {
		return await readFile(join(repoRoot, GATE_RUNS_PATH), "utf8");
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
}

/**
 * What `git rev-parse --verify HEAD` prints in `repoRoot`; undefined when git is missing,
 * fails or is aborted. An argument array and no shell; the command reads only.
 */
export function gitHead(
	repoRoot: string,
	signal: AbortSignal,
): Promise<string | undefined> {
	return new Promise((resolve) => {
		try {
			execFile(
				"git",
				["rev-parse", "--verify", "HEAD"],
				{
					cwd: repoRoot,
					signal,
					windowsHide: true,
					env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" },
				},
				(error, stdout) => resolve(error === null ? stdout : undefined),
			);
		} catch {
			resolve(undefined);
		}
	});
}

export interface DoctorDatabase {
	readonly driver: "postgres" | "pglite";
	readonly db: Database;
	close(): Promise<void>;
}

/**
 * PostgreSQL when DATABASE_URL is set: one connection under the per-turn limits of the
 * environment given, never migrated, connection errors not logged (the result line says it).
 * Otherwise undefined: the embedded database is one process's own, and opening its directory
 * writes to it (and creates it when missing), so this command does not open it.
 */
export async function openDoctorDatabase(
	env: Readonly<Record<string, string | undefined>>,
): Promise<DoctorDatabase | undefined> {
	const connectionString = env.DATABASE_URL;
	if (!connectionString) return undefined;
	const handle = await createDatabase({
		connectionString,
		limits: loadDatabaseLimits(env),
		profile: "turn",
		poolMax: 1,
		logger: { warn: () => undefined },
	});
	return {
		driver: handle.driver,
		db: handle.db,
		close: () => handle.close(),
	};
}
