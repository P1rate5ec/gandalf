import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type {
	NodePgDatabase,
	NodePgQueryResultHKT,
} from "drizzle-orm/node-postgres";
import { drizzle as drizzleNodePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import pg from "pg";
import * as schema from "./schema.js";

/**
 * The database handle services depend on. It is the same typed query surface
 * whichever driver is underneath (PGlite or node-postgres).
 */
export type Database = NodePgDatabase<typeof schema>;
export type { NodePgQueryResultHKT as DatabaseQueryResult };

export interface CreateDatabaseOptions {
	/** Real Postgres when set. Takes precedence over `dataDir`. */
	readonly connectionString?: string;
	/** PGlite on-disk directory (for example `var/pglite`); in-memory when undefined. */
	readonly dataDir?: string;
}

export interface DatabaseHandle {
	readonly db: Database;
	readonly driver: "postgres" | "pglite";
	close(): Promise<void>;
}

export const MIGRATIONS_FOLDER = fileURLToPath(
	new URL("./migrations", import.meta.url),
);

export async function createDatabase(
	options: CreateDatabaseOptions = {},
): Promise<DatabaseHandle> {
	if (options.connectionString !== undefined) {
		const pool = new pg.Pool({ connectionString: options.connectionString });
		return {
			db: drizzleNodePg(pool, { schema }),
			driver: "postgres",
			close: () => pool.end(),
		};
	}
	if (options.dataDir !== undefined) {
		// PGlite creates the leaf directory only.
		mkdirSync(dirname(options.dataDir), { recursive: true });
	}
	// Single options object: the (dataDir, options) overload drops extensions
	// when dataDir is undefined (verified against PGlite 0.5.16).
	const client = new PGlite({
		...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
		extensions: { btree_gist },
	});
	await client.waitReady;
	// Both drivers expose the same query builder API and `execute()` row shape;
	// only the result type parameter differs, so this cast is safe.
	const db = drizzlePglite(client, { schema }) as unknown as Database;
	return { db, driver: "pglite", close: () => client.close() };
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

/** Apply every pending migration. Safe to call repeatedly. */
export async function migrate(db: Database): Promise<void> {
	const config = { migrationsFolder: MIGRATIONS_FOLDER };
	const internals = db as unknown as MigratableDatabase;
	await internals.dialect.migrate(
		readMigrationFiles(config),
		internals.session,
		config,
	);
}
