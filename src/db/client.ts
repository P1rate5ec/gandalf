import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
	PGlite,
	type QueryOptions,
	type Results,
	type Transaction,
} from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type {
	NodePgDatabase,
	NodePgQueryResultHKT,
} from "drizzle-orm/node-postgres";
import { drizzle as drizzleNodePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import {
	DATABASE_LIMIT_DEFAULTS,
	DATABASE_LIMIT_RANGES,
	type DatabaseLimits,
	loadDatabaseLimits,
} from "../config/env.js";
import {
	ClientState,
	createBoundedPool,
	type DatabaseHealth,
	type DatabaseLogger,
	MAINTENANCE_SESSIONS,
	STDERR_LOGGER,
} from "./bounded_pg.js";
import { DatabaseClosedError, DatabaseConfigError } from "./errors.js";
import * as schema from "./schema.js";

export type { DatabaseLimits } from "../config/env.js";
export type {
	DatabaseHealth,
	DatabaseHealthReason,
	DatabaseLogger,
} from "./bounded_pg.js";
export {
	DatabaseClosedError,
	DatabaseConfigError,
	DatabaseUnavailableError,
	type DatabaseUnavailableReason,
	DatabaseUsageError,
} from "./errors.js";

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
	/**
	 * PostgreSQL only. Absent: read from the environment (`loadDatabaseLimits`, the
	 * DATABASE_*_MS variables, refused at start-up when malformed). Given: any limit left
	 * out takes its documented default; every value is checked against the same ranges.
	 */
	readonly limits?: Partial<DatabaseLimits>;
	/** Where connection errors are logged (event, reason, error class, plain code). Default: one JSON line on stderr. */
	readonly logger?: DatabaseLogger;
	/** PostgreSQL only: the pool size (default 10). */
	readonly poolMax?: number;
}

export interface DatabaseHandle {
	readonly db: Database;
	readonly driver: "postgres" | "pglite";
	close(): Promise<void>;
}

/** What `createDatabase` returns: a handle that also reports its health (DB-5). */
export interface ManagedDatabaseHandle extends DatabaseHandle {
	/** Unhealthy after a failure; healthy again only after a query has succeeded. */
	health(): DatabaseHealth;
}

export const MIGRATIONS_FOLDER = fileURLToPath(
	new URL("./migrations", import.meta.url),
);

/** Connection-string parameters that would replace the client's own bounds. */
const BOUND_PARAMETERS = [
	"statement_timeout",
	"idle_in_transaction_session_timeout",
	"query_timeout",
] as const;

/** DB-11: refuses an unusable connection string; the message never contains it. */
function checkConnectionString(connectionString: string): void {
	if (connectionString === "" || connectionString.trim() !== connectionString)
		throw new DatabaseConfigError(
			"the database connection string is empty or has surrounding whitespace",
		);
	let url: URL;
	try {
		url = new URL(connectionString);
	} catch {
		throw new DatabaseConfigError(
			"the database connection string is not a valid URL",
		);
	}
	if (url.protocol !== "postgres:" && url.protocol !== "postgresql:")
		throw new DatabaseConfigError(
			"the database connection string must be a postgres:// or postgresql:// URL",
		);
	for (const name of BOUND_PARAMETERS)
		if (url.searchParams.has(name))
			throw new DatabaseConfigError(
				`the database connection string must not set ${name}: the client sets its own bounds`,
			);
}

/** The same ranges and orderings as the environment (DB-7, DB-8: never without a limit). */
function checkLimits(limits: DatabaseLimits): DatabaseLimits {
	for (const [name, range] of Object.entries(DATABASE_LIMIT_RANGES)) {
		const value = limits[name as keyof DatabaseLimits];
		if (!Number.isSafeInteger(value) || value < range.min || value > range.max)
			throw new DatabaseConfigError(`database limit ${name} is out of range`);
	}
	if (limits.readDeadlineMs <= limits.statementTimeoutMs)
		throw new DatabaseConfigError(
			"database limit readDeadlineMs must exceed statementTimeoutMs",
		);
	if (limits.maintenanceTimeoutMs <= limits.statementTimeoutMs)
		throw new DatabaseConfigError(
			"database limit maintenanceTimeoutMs must exceed statementTimeoutMs",
		);
	return Object.freeze({ ...limits });
}

interface Managed {
	/** Runs `work` on one dedicated session under the maintenance timeout (DB-8). */
	maintenance<T>(work: (db: Database) => Promise<T>): Promise<T>;
}

/** The handles this module created, so `migrate` can find their maintenance path. */
const MANAGED = new WeakMap<object, Managed>();

export async function createDatabase(
	options: CreateDatabaseOptions = {},
): Promise<ManagedDatabaseHandle> {
	if (options.connectionString !== undefined)
		return createPostgres(options.connectionString, options);
	return createPglite(options);
}

function createPostgres(
	connectionString: string,
	options: CreateDatabaseOptions,
): ManagedDatabaseHandle {
	checkConnectionString(connectionString);
	const limits = checkLimits(
		options.limits === undefined
			? loadDatabaseLimits(process.env)
			: { ...DATABASE_LIMIT_DEFAULTS, ...options.limits },
	);
	const state = new ClientState(limits, options.logger ?? STDERR_LOGGER);
	const pool = createBoundedPool(connectionString, state, options.poolMax);
	const db = drizzleNodePg(pool, { schema });
	MANAGED.set(db, {
		async maintenance(work) {
			const session = await pool.connect();
			MAINTENANCE_SESSIONS.add(session);
			try {
				await session.query(
					"select set_config('statement_timeout', $1, false)",
					[String(limits.maintenanceTimeoutMs)],
				);
				return await work(drizzleNodePg(session, { schema }) as Database);
			} finally {
				// Never handed back for per-turn use: the pool discards it.
				session.release(true);
			}
		},
	});
	return {
		db,
		driver: "postgres",
		close: () => pool.end(),
		health: () => state.health(),
	};
}

async function createPglite(
	options: CreateDatabaseOptions,
): Promise<ManagedDatabaseHandle> {
	if (options.dataDir !== undefined) {
		// PGlite creates the leaf directory only.
		mkdirSync(dirname(options.dataDir), { recursive: true });
	}
	const state = new ClientState(DATABASE_LIMIT_DEFAULTS, STDERR_LOGGER);
	// PGlite runs queries of its own while it starts; only the caller's count (DB-5).
	let started = false;
	const succeeded = () => {
		if (started) state.succeeded();
	};
	// DB-10: the concepts that apply in-process are use after close and health from a
	// real query. Timeouts, read deadlines and dropped connections are PostgreSQL-only.
	class ManagedPGlite extends PGlite {
		override async query<T>(
			query: string,
			params?: unknown[],
			queryOptions?: QueryOptions,
		): Promise<Results<T>> {
			if (state.closed) throw new DatabaseClosedError();
			const result = await super.query<T>(query, params, queryOptions);
			succeeded();
			return result;
		}
		override async exec(
			query: string,
			queryOptions?: QueryOptions,
		): Promise<Array<Results>> {
			if (state.closed) throw new DatabaseClosedError();
			const result = await super.exec(query, queryOptions);
			succeeded();
			return result;
		}
		override async transaction<T>(
			callback: (tx: Transaction) => Promise<T>,
		): Promise<T> {
			if (state.closed) throw new DatabaseClosedError();
			const result = await super.transaction(callback);
			succeeded();
			return result;
		}
	}
	// Single options object: the (dataDir, options) overload drops extensions
	// when dataDir is undefined (verified against PGlite 0.5.16).
	const client = new ManagedPGlite({
		...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
		extensions: { btree_gist },
	});
	await client.waitReady;
	started = true;
	// Both drivers expose the same query builder API and `execute()` row shape;
	// only the result type parameter differs, so this cast is safe.
	const db = drizzlePglite(client, { schema }) as unknown as Database;
	let closing: Promise<void> | undefined;
	return {
		db,
		driver: "pglite",
		close: () => {
			state.close();
			closing ??= client.close();
			return closing;
		},
		health: () => state.health(),
	};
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
