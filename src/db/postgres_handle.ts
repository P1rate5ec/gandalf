import { drizzle as drizzleNodePg } from "drizzle-orm/node-postgres";
import type pg from "pg";
import {
	DATABASE_LIMIT_DEFAULTS,
	DATABASE_LIMIT_RANGES,
	type DatabaseLimits,
	loadDatabaseLimits,
} from "../config/env.js";
import { createBoundedPool } from "./bounded_pool.js";
import {
	ClientState,
	type DatabaseLogger,
	type DatabaseProfile,
	MAINTENANCE_SESSIONS,
	STDERR_LOGGER,
} from "./client_state.js";
import { DatabaseConfigError } from "./errors.js";
import type {
	CreateDatabaseOptions,
	Database,
	ManagedDatabaseHandle,
} from "./handle.js";
import * as schema from "./schema.js";

/**
 * CORE-9 / SEC-1, D-031: the PostgreSQL side of the database client. A handle is a bounded
 * pool (bounded_pool.ts) behind drizzle, plus a maintenance path for the start-up migration
 * (DB-8); a session is one checked-out connection of a bounded pool of one (DR-7).
 */

/** Connection-string parameters that would replace the client's own bounds. */
const BOUND_PARAMETERS = [
	"statement_timeout",
	"lock_timeout",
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
	if (limits.lockTimeoutMs >= limits.statementTimeoutMs)
		throw new DatabaseConfigError(
			"database limit lockTimeoutMs must be below statementTimeoutMs",
		);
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

export interface Managed {
	/** Runs `work` on one dedicated session under the maintenance timeout (DB-8). */
	maintenance<T>(work: (db: Database) => Promise<T>): Promise<T>;
}

/** The handles this module created, so `migrate` can find their maintenance path. */
export const MANAGED = new WeakMap<object, Managed>();

/** The checked state of a PostgreSQL handle or session (connection string, limits, profile). */
function postgresState(
	connectionString: string,
	options: Pick<CreateDatabaseOptions, "limits" | "logger" | "profile">,
): ClientState {
	checkConnectionString(connectionString);
	const limits = checkLimits(
		options.limits === undefined
			? loadDatabaseLimits(process.env)
			: { ...DATABASE_LIMIT_DEFAULTS, ...options.limits },
	);
	const profile = options.profile ?? "turn";
	if (profile !== "turn" && profile !== "batch")
		throw new DatabaseConfigError("unknown database profile");
	return new ClientState(limits, options.logger ?? STDERR_LOGGER, profile);
}

export function createPostgres(
	connectionString: string,
	options: CreateDatabaseOptions,
): ManagedDatabaseHandle {
	const state = postgresState(connectionString, options);
	const limits = state.limits;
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

/** One PostgreSQL session for a command that must run several statements on one connection. */
export interface DatabaseSession {
	query(
		text: string,
		values?: readonly unknown[],
	): Promise<{ rows: Record<string, unknown>[] }>;
	close(): Promise<void>;
}

export interface OpenSessionOptions {
	readonly connectionString: string;
	/** As for createDatabase: absent reads the environment, given fills in the defaults. */
	readonly limits?: Partial<DatabaseLimits>;
	readonly logger?: DatabaseLogger;
	readonly profile?: DatabaseProfile;
}

/**
 * DR-7: one checked-out connection of a bounded pool of one, with every bound of
 * `createDatabase` (`db:grant-runtime` runs its transaction on it). `close()` hands the
 * connection back and ends the pool; it is safe to call more than once.
 */
export async function openSession(
	options: OpenSessionOptions,
): Promise<DatabaseSession> {
	const state = postgresState(options.connectionString, options);
	const pool = createBoundedPool(options.connectionString, state, 1);
	let session: pg.PoolClient;
	try {
		session = await pool.connect();
	} catch (error) {
		await pool.end().catch(() => undefined);
		throw error;
	}
	let closing: Promise<void> | undefined;
	return {
		query: async (text, values) => {
			const result = await session.query(
				text,
				values === undefined ? undefined : [...values],
			);
			return { rows: result.rows as Record<string, unknown>[] };
		},
		close: () => {
			closing ??= (async () => {
				session.release();
				await pool.end();
			})();
			return closing;
		},
	};
}
