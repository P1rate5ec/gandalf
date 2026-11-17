import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type {
	CreateDatabaseOptions,
	Database,
	ManagedDatabaseHandle,
} from "./handle.js";
import { createPglite } from "./pglite_handle.js";
import { createPostgres, MANAGED } from "./postgres_handle.js";

export type { DatabaseLimits } from "../config/env.js";
export type {
	DatabaseHealth,
	DatabaseHealthReason,
	DatabaseLogger,
	DatabaseProfile,
} from "./client_state.js";
export {
	DatabaseClosedError,
	DatabaseConfigError,
	DatabaseUnavailableError,
	type DatabaseUnavailableReason,
	DatabaseUsageError,
} from "./errors.js";
export type {
	CreateDatabaseOptions,
	Database,
	DatabaseHandle,
	DatabaseQueryResult,
	ManagedDatabaseHandle,
} from "./handle.js";
export {
	type DatabaseSession,
	type OpenSessionOptions,
	openSession,
} from "./postgres_handle.js";

/**
 * CORE-9 / SEC-1, D-031: the one way the code opens the database. PostgreSQL when a
 * connection string is given (postgres_handle.ts: every query bounded, every failure typed,
 * every driver error cleaned), else the embedded PGlite (pglite_handle.ts).
 */

export const MIGRATIONS_FOLDER = fileURLToPath(
	new URL("./migrations", import.meta.url),
);

export async function createDatabase(
	options: CreateDatabaseOptions = {},
): Promise<ManagedDatabaseHandle> {
	if (options.connectionString !== undefined)
		return createPostgres(options.connectionString, options);
	return createPglite(options);
}

/**
 * drizzle-orm's per-driver migrators are thin wrappers around the dialect's
 * `migrate`; both members are marked internal in the typings, so reach them
 * through a narrow structural type. This keeps one code path for both drivers.
 */
interface MigratableDatabase {
	readonly dialect: {
		migrate(
			migrations: ReturnType<typeof readMigrationFiles>,
			session: unknown,
			config: { migrationsFolder: string },
		): Promise<void>;
	};
	readonly session: unknown;
}

export interface MigrateOptions {
	/** Another migrations folder (tests only); the repository's own by default. */
	readonly migrationsFolder?: string;
}

/**
 * Apply every pending migration. Safe to call repeatedly. On a PostgreSQL handle from
 * `createDatabase` it runs on one dedicated session under the maintenance timeout and
 * its longer read deadline, never under the per-turn limits (DB-8); that session is
 * discarded afterwards. A database built outside this module (only the PostgreSQL test
 * harness does that; the import-boundary check keeps `pg` out of everything but src/db
 * and src/services) runs without that wrapper.
 */
export async function migrate(
	db: Database,
	options: MigrateOptions = {},
): Promise<void> {
	const config = {
		migrationsFolder: options.migrationsFolder ?? MIGRATIONS_FOLDER,
	};
	const migrations = readMigrationFiles(config);
	const run = async (target: Database) => {
		const internals = target as unknown as MigratableDatabase;
		await internals.dialect.migrate(migrations, internals.session, config);
	};
	const managed = MANAGED.get(db);
	if (managed !== undefined) {
		await managed.maintenance(run);
		return;
	}
	await run(db);
}
