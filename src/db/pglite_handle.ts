import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
	messages,
	PGlite,
	type QueryOptions,
	type Results,
	type Transaction,
	TransactionAbortedError,
} from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { DATABASE_LIMIT_DEFAULTS } from "../config/env.js";
import { cleanDriverError, isDriverError, redactValues } from "./classify.js";
import { ClientState, STDERR_LOGGER } from "./client_state.js";
import { DatabaseClosedError } from "./errors.js";
import type {
	CreateDatabaseOptions,
	Database,
	ManagedDatabaseHandle,
} from "./handle.js";
import * as schema from "./schema.js";

/** CORE-9 / SEC-1, D-031 (DB-10): the embedded database (PGlite) side of the database client. */

export async function createPglite(
	options: CreateDatabaseOptions,
): Promise<ManagedDatabaseHandle> {
	if (options.dataDir !== undefined) {
		// PGlite creates the leaf directory only.
		mkdirSync(dirname(options.dataDir), { recursive: true });
	}
	const state = new ClientState(
		DATABASE_LIMIT_DEFAULTS,
		options.logger ?? STDERR_LOGGER,
	);
	// PGlite runs queries of its own while it starts; only the caller's count (DB-5).
	let started = false;
	const succeeded = () => {
		if (started) state.succeeded();
	};
	// DB-10: the concepts that apply in-process are use after close, health from a real
	// query and clean errors (DR-1). Timeouts, read deadlines and dropped connections are
	// PostgreSQL-only.
	class ManagedPGlite extends PGlite {
		override async query<T>(
			query: string,
			params?: unknown[],
			queryOptions?: QueryOptions,
		): Promise<Results<T>> {
			if (state.closed) throw new DatabaseClosedError();
			let result: Results<T>;
			try {
				result = await super.query<T>(query, params, queryOptions);
			} catch (error) {
				throw cleaned(error, params);
			}
			succeeded();
			return result;
		}
		override async exec(
			query: string,
			queryOptions?: QueryOptions,
		): Promise<Array<Results>> {
			if (state.closed) throw new DatabaseClosedError();
			let result: Array<Results>;
			try {
				result = await super.exec(query, queryOptions);
			} catch (error) {
				throw cleaned(error);
			}
			succeeded();
			return result;
		}
		override async transaction<T>(
			callback: (tx: Transaction) => Promise<T>,
		): Promise<T> {
			if (state.closed) throw new DatabaseClosedError();
			let result: T;
			try {
				// PGlite's transaction object runs its statements past `query` and `exec`.
				result = await super.transaction((tx) =>
					callback(cleaningTransaction(tx)),
				);
			} catch (error) {
				throw cleaned(error);
			}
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
 * DR-1 on the embedded database: a failed statement's parameters are overwritten (drizzle
 * builds its wrapper from the same array afterwards) and PGlite's error, which also carries
 * the statement and its parameters, leaves cleaned.
 */
function cleaned(error: unknown, params?: unknown): unknown {
	redactValues(params);
	return isDriverError(error)
		? cleanDriverError(error, PGLITE_ERROR_CLASSES)
		: error;
}

/** The classes PGlite gives a server error; a cleaned copy takes the prototype of its own. */
const PGLITE_ERROR_CLASSES = [
	messages.DatabaseError,
	TransactionAbortedError,
] as const;

/** PGlite's transaction object, with every statement's failure cleaned. */
function cleaningTransaction(tx: Transaction): Transaction {
	return {
		async query<T>(
			query: string,
			params?: unknown[],
			options?: QueryOptions,
		): Promise<Results<T>> {
			try {
				return await tx.query<T>(query, params, options);
			} catch (error) {
				throw cleaned(error, params);
			}
		},
		async sql<T>(
			strings: TemplateStringsArray,
			...params: unknown[]
		): Promise<Results<T>> {
			try {
				return await tx.sql<T>(strings, ...params);
			} catch (error) {
				throw cleaned(error, params);
			}
		},
		async exec(query: string, options?: QueryOptions): Promise<Array<Results>> {
			try {
				return await tx.exec(query, options);
			} catch (error) {
				throw cleaned(error);
			}
		},
		rollback: () => tx.rollback(),
		listen: (channel, callback) => tx.listen(channel, callback),
		get closed() {
			return tx.closed;
		},
	};
}
