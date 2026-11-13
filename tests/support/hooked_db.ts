import type { PGlite, Transaction } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { createMigratedMemoryDatabase } from "../../src/db/template.js";

/** One SQL statement as drizzle sends it to PGlite. */
export interface Statement {
	readonly sql: string;
	readonly params: readonly unknown[];
	/** True inside a transaction (savepoints included). */
	readonly inTransaction: boolean;
}

/** Runs SQL on the same connection or transaction as the statement being hooked; returns the rows. */
export type Run = (
	sql: string,
	params?: unknown[],
) => Promise<Record<string, unknown>[]>;

export interface HookedDatabase {
	/** Use this wherever a Database is expected. */
	readonly db: Database;
	/** Called before every statement; may run SQL first through `run`, or throw to fail the statement. */
	beforeStatement: ((s: Statement, run: Run) => Promise<void> | void) | null;
	/** Called before a top-level transaction begins; `run` executes outside it (autocommit). */
	beforeTransaction: ((run: Run) => Promise<void> | void) | null;
	/** Raw SQL outside any transaction, never hooked. */
	raw: Run;
	close(): Promise<void>;
}

/**
 * A fresh migrated in-memory PGlite whose statements can be intercepted: a test can
 * insert rows at a chosen point between two statements of a service (a concurrent
 * write under read committed), or make a chosen statement fail. SQL the hooks run is
 * not hooked again.
 */
export async function createHookedTestDatabase(): Promise<HookedDatabase> {
	const handle = await createMigratedMemoryDatabase();
	const client = (handle.db as unknown as { $client: PGlite }).$client;
	const runOn =
		(target: Pick<PGlite, "query"> | Transaction): Run =>
		async (sql, params = []) =>
			(await target.query<Record<string, unknown>>(sql, params)).rows;

	const hooked: HookedDatabase = {
		db: undefined as unknown as Database,
		beforeStatement: null,
		beforeTransaction: null,
		raw: runOn(client),
		close: () => handle.close(),
	};
	const query = async (
		target: Pick<PGlite, "query"> | Transaction,
		inTransaction: boolean,
		args: Parameters<PGlite["query"]>,
	) => {
		const [sql, params = []] = args;
		await hooked.beforeStatement?.(
			{ sql, params, inTransaction },
			runOn(target),
		);
		return target.query(...args);
	};
	const wrapTransaction = (tx: Transaction): Transaction =>
		new Proxy(tx, {
			get(target, property, receiver) {
				if (property === "query")
					return (...args: Parameters<PGlite["query"]>) =>
						query(target, true, args);
				const value = Reflect.get(target, property, receiver);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	/** Only what drizzle's PGlite session calls: query and transaction. */
	class HookedClient {
		query(...args: Parameters<PGlite["query"]>) {
			return query(client, false, args);
		}
		async transaction<T>(callback: (tx: Transaction) => Promise<T>) {
			await hooked.beforeTransaction?.(runOn(client));
			return client.transaction((tx) => callback(wrapTransaction(tx)));
		}
	}
	const db = drizzle(new HookedClient() as unknown as PGlite, {
		schema,
	}) as unknown as Database;
	return Object.assign(hooked, { db });
}
