import { createDatabase, type DatabaseHandle, migrate } from "../db/client.js";

export const DEFAULT_PGLITE_DATA_DIR = "var/pglite";

/** The one place the PGlite directory is resolved: unset and empty both mean the default. */
export function resolveDataDir(
	env: Readonly<Record<string, string | undefined>>,
): string {
	return env.PGLITE_DATA_DIR || DEFAULT_PGLITE_DATA_DIR;
}

/** One selection rule for every command (including `db:migrate`): DATABASE_URL => Postgres, else on-disk PGlite. Migrates before returning. */
export async function openDatabase(
	env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<DatabaseHandle> {
	const connectionString = env.DATABASE_URL;
	const handle = await createDatabase(
		connectionString ? { connectionString } : { dataDir: resolveDataDir(env) },
	);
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
