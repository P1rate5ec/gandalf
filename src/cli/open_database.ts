import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EnvError, loadDatabaseLimits } from "../config/env.js";
import {
	createDatabase,
	type DatabaseHandle,
	type DatabaseLogger,
	type DatabaseProfile,
	migrate,
} from "../db/client.js";
import { missingSchemaColumns } from "../db/schema_check.js";

export const DEFAULT_PGLITE_DATA_DIR = "var/pglite";

/** The one place the PGlite directory is resolved: unset and empty both mean the default. */
export function resolveDataDir(
	env: Readonly<Record<string, string | undefined>>,
): string {
	return env.PGLITE_DATA_DIR || DEFAULT_PGLITE_DATA_DIR;
}

export interface OpenDatabaseOptions {
	/**
	 * "env" (the default) follows DATABASE_MIGRATE; "always" migrates whatever it says
	 * (only `pnpm db:migrate`, which runs as the owner role).
	 */
	readonly migrate?: "env" | "always";
	/**
	 * "turn" (the default: the brain, admin, spool:replay) or "batch": the maintenance
	 * limits on every connection, for the offline commands (DR-7).
	 */
	readonly profile?: DatabaseProfile;
	/** Where the database client logs (DR-4). Default: one JSON line on stderr. */
	readonly logger?: DatabaseLogger;
}

/** What DATABASE_MIGRATE says: unset, empty and "auto" are "auto"; any other value but "off" is "invalid". */
export function migrateSetting(
	env: Readonly<Record<string, string | undefined>>,
): "auto" | "off" | "invalid" {
	const value = env.DATABASE_MIGRATE;
	if (value === "off") return "off";
	return value === undefined || value === "" || value === "auto"
		? "auto"
		: "invalid";
}

/**
 * DATABASE_MIGRATE: unset, empty or "auto" migrates; "off" skips (the runtime role has
 * no CREATE, see docs/database_roles.md). Any other value is an EnvError naming the
 * variable, never its value, even under "always" (fail closed on a typo).
 */
function shouldMigrate(
	env: Readonly<Record<string, string | undefined>>,
	mode: "env" | "always",
): boolean {
	const setting = migrateSetting(env);
	const off = setting === "off";
	if (setting === "invalid") {
		throw new EnvError([
			"DATABASE_MIGRATE has an invalid value (expected auto or off)",
		]);
	}
	if (mode === "always") return true;
	if (mode !== "env") throw new Error("openDatabase: unknown migrate option");
	// Production never migrates on startup. The runtime role has no CREATE, and a
	// start must not be the moment the schema changes. `pnpm db:migrate` uses
	// mode "always" and still applies migrations as the owner.
	if (env.NODE_ENV === "production" && !off) {
		throw new EnvError([
			"DATABASE_MIGRATE must be off when NODE_ENV is production; run pnpm db:migrate as the owner role before start",
		]);
	}
	return !off;
}

/**
 * Task 8 (review I-3): DATABASE_MIGRATE=off on a database that lacks a table or column
 * of src/db/schema.ts, or an enum label (Task 3b). `missing` holds up to 10 names, never a
 * value: `table.column` or `enum <type>.<label>`, identifiers of the code's own schema.
 * HR-2: `missing_total` is the full count (`missing` stays capped); the message stays fixed.
 */
export class SchemaBehindError extends Error {
	readonly missing: readonly string[];
	readonly missing_total: number;
	constructor(
		missing: readonly string[],
		missingTotal: number = missing.length,
	) {
		super(
			"database schema is behind the code; run pnpm db:migrate as the owner role",
		);
		this.name = "SchemaBehindError";
		this.missing = missing;
		this.missing_total = Math.max(missingTotal, missing.length);
	}
}

/**
 * HR-2: the printed refusal. The fixed message, then the names of `missing` sorted, then
 * "and N more" for the rest of `missing_total`. Nothing about the connection or the
 * directory: the names come from the code's own schema, never from the database.
 */
export function describeSchemaBehind(error: SchemaBehindError): string {
	const names = [...error.missing].sort();
	if (names.length === 0) return error.message;
	const more = error.missing_total - names.length;
	const tail = more > 0 ? ` and ${more} more` : "";
	return `${error.message} (missing: ${names.join(", ")}${tail})`;
}

export const MAX_MISSING = 10;

/**
 * One selection rule for every command (including `db:migrate`): DATABASE_URL => Postgres,
 * else on-disk PGlite. Migrates before returning unless DATABASE_MIGRATE is "off"; with
 * "off" it refuses (SchemaBehindError, the handle closed) a schema behind the code.
 */
export async function openDatabase(
	env: Readonly<Record<string, string | undefined>> = process.env,
	options: OpenDatabaseOptions = {},
): Promise<DatabaseHandle> {
	// Decided before anything is opened, so a bad value leaves nothing to close.
	const migrateNow = shouldMigrate(env, options.migrate ?? "env");
	// DR-4: the limits of the environment given (not the process's), refused when malformed.
	const limits = loadDatabaseLimits(env);
	const logger = options.logger === undefined ? {} : { logger: options.logger };
	const connectionString = env.DATABASE_URL;
	const handle = await createDatabase(
		connectionString
			? {
					connectionString,
					limits,
					profile: options.profile ?? "turn",
					...logger,
				}
			: { dataDir: resolveDataDir(env), ...logger },
	);
	try {
		if (migrateNow) {
			await migrate(handle.db);
		} else {
			// Sorted before the cap (HR-2): the order of the schema module's exports differs
			// between loaders, so the ten names kept must not depend on it.
			const missing = (await missingSchemaColumns(handle.db)).sort();
			if (missing.length > 0)
				throw new SchemaBehindError(
					missing.slice(0, MAX_MISSING),
					missing.length,
				);
		}
	} catch (error) {
		await handle.close();
		throw error;
	}
	return handle;
}

/**
 * Wraps a command's `main` (inside runCli): a SchemaBehindError prints its one line
 * (describeSchemaBehind) and exits 1 with no stack trace, as runCli does for an EnvError.
 */
export function refuseSchemaBehind(
	name: string,
	main: () => Promise<void>,
	stderr: (text: string) => void = (text) => process.stderr.write(text),
): () => Promise<void> {
	return async () => {
		try {
			await main();
		} catch (error) {
			if (!(error instanceof SchemaBehindError)) throw error;
			stderr(`${name}: ${describeSchemaBehind(error)}\n`);
			process.exitCode = 1;
		}
	};
}

/**
 * True when this module is the process entry point (the direct-run guard). Real paths are
 * compared: run through a symlinked folder, a command must not exit 0 having done nothing.
 */
export function isDirectRun(moduleUrl: string): boolean {
	const entry = process.argv[1];
	if (entry === undefined) return false;
	try {
		return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
	} catch {
		return new URL(`file://${entry}`).pathname === new URL(moduleUrl).pathname;
	}
}
