import { sql } from "drizzle-orm";
import type { Clock } from "../../adapters/clock/port.js";
import type { Database } from "../../db/client.js";
import { printableClass } from "../../db/errors.js";
import {
	checkRuntimeRole,
	isAllowedRoleName,
	type Query,
} from "../../db/runtime_role_check.js";
import { missingSchemaColumns } from "../../db/schema_check.js";
import type { Tx } from "../deps.js";
import { checkDatabase, type ReadinessResult } from "../readiness.js";
import type { ClockFacts, RoleFacts } from "./checks_database.js";

/*
 * `pnpm doctor`: its database reads. Every one runs inside a READ ONLY transaction, so the
 * server itself refuses a write (SQLSTATE 25006) whatever a reused function sends; nothing
 * takes a row lock or an advisory lock, so it is safe beside a brain that is serving calls.
 * What each answer means is decided in checks_database.ts.
 */

/** Runs `work` in a READ ONLY transaction. */
export function readOnly<T>(
	db: Database,
	work: (tx: Tx) => Promise<T>,
): Promise<T> {
	return db.transaction(work, { accessMode: "read only" });
}

/** The readiness probe (src/services/readiness.ts); a transaction that cannot begin is not ok. */
export async function probeDatabase(db: Database): Promise<ReadinessResult> {
	try {
		return await readOnly(db, (tx) => checkDatabase(tx));
	} catch (error) {
		return {
			ok: false,
			code: "database_unavailable",
			error_class: printableClass(error),
		};
	}
}

/** The schema gate's list (src/db/schema_check.ts): what the code declares and the database lacks. */
export function readMissingSchema(db: Database): Promise<string[]> {
	// A transaction has the query surface the gate uses (`execute`).
	return readOnly(db, (tx) => missingSchemaColumns(tx as unknown as Database));
}

/**
 * The runtime-role checker's `Query` on a transaction. The checker's statements use numbered
 * placeholders ($1, $2); each becomes a bound parameter here, never text.
 */
function queryOn(tx: Tx): Query {
	return async (text, params) => {
		const chunks = text.split(/\$(\d+)/).map((part, index) => {
			if (index % 2 === 0) return sql.raw(part);
			const position = Number(part) - 1;
			if (position < 0 || position >= params.length)
				throw new Error(
					"doctor: a statement names a parameter it was not given",
				);
			return sql.param(params[position]);
		});
		const answer = await tx.execute(sql.join(chunks, sql.raw("")));
		return answer.rows as Record<string, unknown>[];
	};
}

/**
 * Who the connected session acts as, who owns the tables, and, when there is exactly one
 * owner and it is another role, what the runtime-role checker (src/db/runtime_role_check.ts)
 * says about the session's role against that owner.
 */
export function readRoleFacts(db: Database): Promise<RoleFacts> {
	return readOnly(db, async (tx) => {
		const who = await tx.execute(
			sql`select current_user::pg_catalog.text as role`,
		);
		const current = who.rows[0]?.role;
		if (who.rows.length !== 1 || typeof current !== "string")
			throw new Error("doctor: the session's role could not be read");
		const owned = await tx.execute(
			sql`select distinct tableowner::pg_catalog.text as owner from pg_catalog.pg_tables where schemaname = 'public' order by 1`,
		);
		const owners = owned.rows.map((row) => row.owner);
		if (!owners.every((owner) => typeof owner === "string"))
			throw new Error("doctor: a table owner could not be read");
		const facts = {
			current_user: current,
			table_owners: owners as string[],
		};
		const [owner] = facts.table_owners;
		if (
			facts.table_owners.length !== 1 ||
			owner === undefined ||
			owner === current ||
			!isAllowedRoleName(owner) ||
			!isAllowedRoleName(current)
		)
			return facts;
		const problems = await checkRuntimeRole(queryOn(tx), {
			runtime_role: current,
			owner_role: owner,
		});
		return { ...facts, problems };
	});
}

const asMs = (value: unknown): number =>
	typeof value === "number" || typeof value === "string"
		? Number(value)
		: Number.NaN;

/** The database server's clock and the newest stored call, bracketed by the process clock. */
export async function readClockFacts(
	db: Database,
	clock: Clock,
): Promise<ClockFacts> {
	const before_ms = clock.now().getTime();
	const answer = await readOnly(db, (tx) =>
		tx.execute(
			sql`select
				(extract(epoch from pg_catalog.clock_timestamp()) * 1000)::pg_catalog.float8 as database_now_ms,
				(select (extract(epoch from max(started_at)) * 1000)::pg_catalog.float8 from calls) as newest_call_ms`,
		),
	);
	const after_ms = clock.now().getTime();
	const row = answer.rows[0];
	if (answer.rows.length !== 1 || row === undefined)
		throw new Error("doctor: the clock read did not return one row");
	return {
		before_ms,
		after_ms,
		database_now_ms: asMs(row.database_now_ms),
		newest_call_ms:
			row.newest_call_ms === null ? null : asMs(row.newest_call_ms),
	};
}
