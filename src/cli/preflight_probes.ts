import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import { inspectStartLock } from "../adapters/spool/start_lock.js";
import { loadDatabaseLimits } from "../config/env.js";
import { createDatabase, type Database } from "../db/client.js";
import type {
	PendingFacts,
	SpoolDirectoryFacts,
	StartLockFacts,
} from "../services/preflight/checks_spool.js";
import { GATE_RUNS_PATH } from "./ci_local.js";

/*
 * `pnpm preflight`: the reads the command makes outside the database and git. Every one is
 * read-only: `stat`, `access`, `readdir` and `readFile` on the spool directory and the gate
 * record, and a PostgreSQL connection that is only read from. Nothing here creates a
 * directory, takes a lock, writes a file or opens the embedded database.
 */

const isMissing = (error: unknown): boolean =>
	["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** access(2) answers from the permission bits; it writes nothing. */
const allowed = (path: string, mode: number): Promise<boolean> =>
	access(path, mode).then(
		() => true,
		() => false,
	);

/** Whether the nearest existing ancestor of `path` is a directory this user may create in. */
async function creatable(path: string): Promise<boolean> {
	for (let parent = dirname(path); ; parent = dirname(parent)) {
		try {
			if (!(await stat(parent)).isDirectory()) return false;
			return await allowed(parent, constants.W_OK | constants.X_OK);
		} catch (error) {
			if (!isMissing(error) || parent === dirname(parent)) return false;
		}
	}
}

/**
 * Does the directory exist, and do its permission bits let this user read, write and enter it?
 * When it is missing: could the brain create it? The brain's own start-up check of hard links
 * (src/adapters/spool/link_check.ts) writes a probe file, so it is not made here.
 */
export async function spoolDirectoryFacts(
	directory: string,
): Promise<SpoolDirectoryFacts> {
	let isDirectory: boolean;
	try {
		isDirectory = (await stat(directory)).isDirectory();
	} catch (error) {
		if (isMissing(error))
			return { kind: "missing", creatable: await creatable(directory) };
		throw error;
	}
	if (!isDirectory) return { kind: "not_a_directory" };
	return {
		kind: "directory",
		usable: await allowed(
			directory,
			constants.R_OK | constants.W_OK | constants.X_OK,
		),
	};
}

/**
 * What a brain's start would be told about `brain.lock`, and the breaker files there, from
 * the lock module's own read-only inspection (it takes, breaks and removes nothing).
 */
export async function startLockFacts(
	directory: string,
): Promise<StartLockFacts & { breaker_files: number }> {
	const seen = await inspectStartLock(directory);
	return {
		state: seen.start === "refused" ? seen.reason : seen.start,
		breaker_files: seen.breaker_files,
		...(seen.holder_pid === undefined ? {} : { holder_pid: seen.holder_pid }),
	};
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

export interface PreflightDatabase {
	readonly driver: "postgres" | "pglite";
	readonly db: Database;
	close(): Promise<void>;
}

/**
 * PostgreSQL when DATABASE_URL is set: one connection under the per-turn limits of the
 * environment given, never migrated, connection errors not logged (the result line says it,
 * and a log line on stdout or stderr would break `--json`). Otherwise undefined: the embedded
 * database is one process's own, and opening its directory writes to it (and creates it when
 * missing), so this command does not open it. `create` is injected by a test only.
 */
export async function openPreflightDatabase(
	env: Readonly<Record<string, string | undefined>>,
	create: typeof createDatabase = createDatabase,
): Promise<PreflightDatabase | undefined> {
	const connectionString = env.DATABASE_URL;
	if (!connectionString) return undefined;
	const handle = await create({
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
