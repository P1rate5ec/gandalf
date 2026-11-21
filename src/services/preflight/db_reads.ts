import { type SQL, sql } from "drizzle-orm";
import type { Clock } from "../../adapters/clock/port.js";
import type { Database } from "../../db/client.js";
import { describeFailure } from "../../db/describe_failure.js";
import {
	APPEND_ONLY_TABLES,
	RUNTIME_TABLE_PRIVILEGES,
} from "../../db/runtime_role.js";
import {
	checkRuntimeRole,
	isAllowedRoleName,
	type Query,
} from "../../db/runtime_role_check.js";
import { missingSchemaColumns } from "../../db/schema_check.js";
import { sqlState, type Tx } from "../deps.js";
import { checkDatabase } from "../readiness.js";
import type {
	ClockFacts,
	ReachFacts,
	RoleFacts,
	SchemaFacts,
} from "./checks_database.js";

/*
 * `pnpm preflight`: its database reads. Every one runs inside a READ ONLY transaction, so the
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

/**
 * The readiness probe (src/services/readiness.ts). A failure is reported as its class and
 * plain code or typed reason (describeFailure, DR-1), never its message; a connection the
 * server refused is told apart by its SQLSTATE (review DR2-8).
 */
export async function probeDatabase(db: Database): Promise<ReachFacts> {
	try {
		const ready = await readOnly(db, (tx) => checkDatabase(tx));
		return ready.ok ? { ok: true } : { ok: false, error: ready.error_class };
	} catch (error) {
		return failureFacts(error);
	}
}

/** A failure to open or to read, as the reachable line reports it: class, plain code, SQLSTATE. */
export function failureFacts(error: unknown): ReachFacts {
	const state = sqlState(error);
	return {
		ok: false,
		error: describeFailure(error),
		...(state === undefined ? {} : { sqlstate: state }),
	};
}

const countOf = (rows: readonly Record<string, unknown>[]): number => {
	const n = Number(rows[0]?.n);
	if (rows.length !== 1 || !Number.isInteger(n) || n < 0)
		throw new Error("preflight: a count could not be read");
	return n;
};

/**
 * The schema gate's list (src/db/schema_check.ts), with what tells "behind" from "not visible
 * to this role": the columns of schema public the session sees, and the tables the catalog has.
 */
export function readSchemaFacts(db: Database): Promise<SchemaFacts> {
	return readOnly(db, async (tx) => {
		// A transaction has the query surface the gate uses (`execute`).
		const missing = await missingSchemaColumns(tx as unknown as Database);
		const columns = await tx.execute(
			sql`select pg_catalog.count(*)::pg_catalog.int4 as n from information_schema.columns where table_schema = 'public'`,
		);
		const tables = await tx.execute(
			sql`select pg_catalog.count(*)::pg_catalog.int4 as n from pg_catalog.pg_tables where schemaname = 'public'`,
		);
		return {
			missing,
			visible_columns: countOf(columns.rows),
			public_tables: countOf(tables.rows),
		};
	});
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
					"preflight: a statement names a parameter it was not given",
				);
			return sql.param(params[position]);
		});
		const answer = await tx.execute(sql.join(chunks, sql.raw("")));
		return answer.rows as Record<string, unknown>[];
	};
}

/**
 * Which of the runtime role's grants the session holds. The list is the grant statements' own
 * (src/db/runtime_role.ts): USAGE on schema public, and each of RUNTIME_TABLE_PRIVILEGES on
 * every table of schema public, except UPDATE on the append-only tables (statement 4 takes it
 * away; holding it is the checker's business, not a missing grant).
 */
async function readGrants(
	tx: Tx,
): Promise<Pick<RoleFacts, "grants_held" | "grants_missing">> {
	const privileges: SQL[] = RUNTIME_TABLE_PRIVILEGES.map(
		(privilege) => sql`(${sql.param(privilege)}::pg_catalog.text)`,
	);
	const answer = await tx.execute(
		sql`select c.relname::pg_catalog.text as table_name, p.privilege,
				pg_catalog.has_table_privilege(c.oid, p.privilege) as held
			from pg_catalog.pg_class c
			join pg_catalog.pg_namespace n on n.oid = c.relnamespace
			cross join (values ${sql.join(privileges, sql`, `)}) as p(privilege)
			where n.nspname = 'public' and c.relkind in ('r', 'p')
			order by 1, 2`,
	);
	const usage = await tx.execute(
		sql`select pg_catalog.has_schema_privilege('public', 'USAGE') as held`,
	);
	const appendOnly: readonly string[] = APPEND_ONLY_TABLES;
	let held = 0; // table privileges only
	const missing: string[] = [];
	for (const row of answer.rows) {
		const { table_name: table, privilege, held: has } = row;
		if (
			typeof table !== "string" ||
			typeof privilege !== "string" ||
			typeof has !== "boolean"
		)
			throw new Error("preflight: a privilege row has an unexpected shape");
		if (privilege === "UPDATE" && appendOnly.includes(table)) continue;
		if (has) held++;
		else missing.push(`${table}.${privilege}`);
	}
	const schemaUsage = usage.rows[0]?.held;
	if (usage.rows.length !== 1 || typeof schemaUsage !== "boolean")
		throw new Error("preflight: the schema privilege could not be read");
	// Not counted as held: PUBLIC has USAGE on schema public, so a role with no grant has it too.
	if (!schemaUsage) missing.push("schema public.USAGE");
	return { grants_held: held, grants_missing: missing };
}

/**
 * Who the connected session acts as, whether it is a superuser, who owns the tables, which
 * grants it holds, and, when there is exactly one owner and it is another role, what the
 * runtime-role checker (src/db/runtime_role_check.ts) says about it against that owner.
 */
export function readRoleFacts(db: Database): Promise<RoleFacts> {
	return readOnly(db, async (tx) => {
		const who = await tx.execute(
			sql`select current_user::pg_catalog.text as role,
				(select r.rolsuper from pg_catalog.pg_roles r where r.rolname = current_user) as is_superuser`,
		);
		const current = who.rows[0]?.role;
		const superuser = who.rows[0]?.is_superuser;
		if (
			who.rows.length !== 1 ||
			typeof current !== "string" ||
			typeof superuser !== "boolean"
		)
			throw new Error("preflight: the session's role could not be read");
		const owned = await tx.execute(
			sql`select distinct tableowner::pg_catalog.text as owner from pg_catalog.pg_tables where schemaname = 'public' order by 1`,
		);
		const owners = owned.rows.map((row) => row.owner);
		if (!owners.every((owner) => typeof owner === "string"))
			throw new Error("preflight: a table owner could not be read");
		const facts = {
			current_user: current,
			is_superuser: superuser,
			table_owners: owners as string[],
			...(await readGrants(tx)),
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

/**
 * The database server's clock and the newest stored call that is not simulated (the caps
 * count no simulated row), bracketed by the process clock.
 */
export async function readClockFacts(
	db: Database,
	clock: Clock,
): Promise<ClockFacts> {
	const before_ms = clock.now().getTime();
	const answer = await readOnly(db, (tx) =>
		tx.execute(
			sql`select
				(extract(epoch from pg_catalog.clock_timestamp()) * 1000)::pg_catalog.float8 as database_now_ms,
				(select (extract(epoch from max(c.started_at)) * 1000)::pg_catalog.float8
					from public.calls c where c.is_simulated = false) as newest_call_ms`,
		),
	);
	const after_ms = clock.now().getTime();
	const row = answer.rows[0];
	if (answer.rows.length !== 1 || row === undefined)
		throw new Error("preflight: the clock read did not return one row");
	return {
		before_ms,
		after_ms,
		database_now_ms: asMs(row.database_now_ms),
		newest_call_ms:
			row.newest_call_ms === null ? null : asMs(row.newest_call_ms),
	};
}
