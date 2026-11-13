import { EnvError } from "../config/env.js";
import { createDatabase, type DatabaseHandle, migrate } from "../db/client.js";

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
	const value = env.DATABASE_MIGRATE;
	const off = value === "off";
	if (!off && value !== undefined && value !== "" && value !== "auto") {
		throw new EnvError([
			"DATABASE_MIGRATE has an invalid value (expected auto or off)",
		]);
	}
	if (mode === "always") return true;
	if (mode !== "env") throw new Error("openDatabase: unknown migrate option");
	return !off;
}

/** One selection rule for every command (including `db:migrate`): DATABASE_URL => Postgres, else on-disk PGlite. Migrates before returning unless DATABASE_MIGRATE is "off". */
export async function openDatabase(
	env: Readonly<Record<string, string | undefined>> = process.env,
	options: OpenDatabaseOptions = {},
): Promise<DatabaseHandle> {
	// Decided before anything is opened, so a bad value leaves nothing to close.
	const migrateNow = shouldMigrate(env, options.migrate ?? "env");
	const connectionString = env.DATABASE_URL;
	const handle = await createDatabase(
		connectionString ? { connectionString } : { dataDir: resolveDataDir(env) },
	);
	if (!migrateNow) return handle;
	try {
		await migrate(handle.db);
	} catch (error) {
		await handle.close();
		throw error;
	}
	return handle;
}

/** True when this module is the process entry point (the direct-run guard). */
export function isDirectRun(moduleUrl: string): boolean {
	const entry = process.argv[1];
	return (
		entry !== undefined &&
		new URL(`file://${entry}`).pathname === new URL(moduleUrl).pathname
	);
}
