import { sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { Clock } from "../adapters/clock/port.js";
import type { IdGenerator } from "../adapters/ids/port.js";
import type { BusinessConfig } from "../config/business.js";
import type { Database } from "../db/client.js";
import { calls } from "../db/schema.js";

/** A transaction handle; it has the same query surface as the database. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DbOrTx = Database | Tx;

/** Explicit dependencies of every service. No globals, no Date.now(), no randomness. */
export interface ServiceDeps {
	readonly db: DbOrTx;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly config: BusinessConfig;
}

/** Unexpected failure inside a service. The cause is preserved; the message carries no customer data. */
export class ServiceError extends Error {
	readonly operation: string;
	constructor(operation: string, message: string, options?: ErrorOptions) {
		super(`${operation}: ${message}`, options);
		this.name = "ServiceError";
		this.operation = operation;
	}
}

/** Runs `work` in a transaction (a savepoint when `deps.db` is already a transaction). */
export function inTransaction<T>(
	deps: ServiceDeps,
	work: (tx: Tx, txDeps: ServiceDeps) => Promise<T>,
): Promise<T> {
	return deps.db.transaction((tx) => work(tx, { ...deps, db: tx }));
}

/**
 * `inTransaction` as a new READ COMMITTED transaction, whatever the session's default isolation
 * (review T3-7): each statement then reads what other transactions committed before it, so a read
 * made after waiting on a lock sees the rows the lock's holder committed. A savepoint cannot
 * change its transaction's level, so this refuses to run inside a transaction (fail closed).
 */
export function inReadCommittedTransaction<T>(
	deps: ServiceDeps,
	work: (tx: Tx, txDeps: ServiceDeps) => Promise<T>,
): Promise<T> {
	if (deps.db instanceof PgTransaction)
		return Promise.reject(
			new ServiceError(
				"inReadCommittedTransaction",
				"an isolation level can only be set on a new transaction",
			),
		);
	return (deps.db as Database).transaction(
		(tx) => work(tx, { ...deps, db: tx }),
		{ isolationLevel: "read committed" },
	);
}

/** SQLSTATE of a driver error anywhere in the cause chain (drizzle wraps driver errors). */
export function sqlState(error: unknown): string | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
		const code = (current as { code?: unknown }).code;
		if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
		current = current.cause;
	}
	return undefined;
}

export const SQLSTATE_EXCLUSION_VIOLATION = "23P01";
export const SQLSTATE_UNIQUE_VIOLATION = "23505";

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Model-supplied identifiers are checked before they reach a uuid column. */
export function isUuid(value: string): boolean {
	return UUID_PATTERN.test(value);
}

/** Serializes per-call writes: locks the call row until the transaction ends. */
export async function lockCall(
	tx: Tx,
	call_id: string,
): Promise<{
	id: string;
	contact_id: string | null;
	from_e164: string | null;
}> {
	const result = await tx.execute(
		sql`select ${calls.id} as id, ${calls.contactId} as contact_id, ${calls.fromE164} as from_e164 from ${calls} where ${calls.id} = ${call_id} for no key update`,
	);
	const row = result.rows[0];
	if (row === undefined) {
		throw new ServiceError("lockCall", "call not found");
	}
	return {
		id: String(row.id),
		contact_id: row.contact_id === null ? null : String(row.contact_id),
		from_e164: row.from_e164 === null ? null : String(row.from_e164),
	};
}
