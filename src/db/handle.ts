import type {
	NodePgDatabase,
	NodePgQueryResultHKT,
} from "drizzle-orm/node-postgres";
import type { DatabaseLimits } from "../config/env.js";
import type {
	DatabaseHealth,
	DatabaseLogger,
	DatabaseProfile,
} from "./client_state.js";
import type * as schema from "./schema.js";

/** CORE-9 / SEC-1, D-031: the handle types every driver path shares (re-exported by client.ts). */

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
	/** PostgreSQL only: "turn" (default) or "batch", the maintenance limits on every connection (DR-7). */
	readonly profile?: DatabaseProfile;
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
