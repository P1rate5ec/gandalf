import pg from "pg";
import { MIN_SERVER_VERSION_NUM } from "../cli/run_pg_tests.js";

/**
 * The non-owner runtime role (migration 0003, T-14, security M-4). The append-only
 * triggers bind ordinary DML only: whoever owns a table, or holds superuser, can disable
 * or drop them. The application therefore connects as a role that only reads, inserts
 * and updates, and this module builds its grants and refuses a role that is secretly
 * privileged. See docs/database_roles.md.
 */

/** An unquoted-safe PostgreSQL role name: lower case, at most 63 bytes. */
export const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export interface RuntimeRoles {
	readonly runtime_role: string;
	readonly owner_role: string;
}

export type RoleProblem =
	| "server_older_than_15"
	| "superuser"
	| "createrole"
	| "createdb"
	| "bypassrls"
	| "member_of_privileged"
	| "member_of_owner"
	| "owns_tables"
	| "create_on_public"
	| "owns_database_or_schema"
	| "not_found";

/** Problems the statements themselves fix, so they are ignored before applying. */
export const FIXED_BY_GRANTS: readonly RoleProblem[] = Object.freeze([
	"create_on_public",
] as const);

export type GrantOutcome =
	| { ok: true; statements: 7 }
	| { ok: false; stage: "before" | "after"; problems: RoleProblem[] };

type Query = (
	sql: string,
	params: unknown[],
) => Promise<Record<string, unknown>[]>;

export interface GrantQueryClient {
	query(
		text: string,
		values?: unknown[],
	): Promise<{ rows: Record<string, unknown>[] }>;
}

/**
 * Both names must match ROLE_NAME and differ. GRANT statements cannot take parameters,
 * so this check is what keeps a role name from becoming SQL.
 */
function validateRoles(roles: RuntimeRoles): void {
	for (const [slot, name] of [
		["runtime_role", roles.runtime_role],
		["owner_role", roles.owner_role],
	] as const) {
		if (typeof name !== "string" || !ROLE_NAME.test(name)) {
			throw new Error(
				`${slot} is not a valid role name (lower-case letters, digits and _, at most 63 characters)`,
			);
		}
	}
	if (roles.runtime_role === roles.owner_role) {
		throw new Error("runtime_role and owner_role must be different roles");
	}
}

/** The seven grant statements, copy fixed by the plan. Re-run them after every migration. */
export function runtimeRoleStatements(roles: RuntimeRoles): string[] {
	validateRoles(roles);
	const runtime = `"${roles.runtime_role}"`;
	const owner = `"${roles.owner_role}"`;
	return [
		"REVOKE CREATE ON SCHEMA public FROM PUBLIC;",
		`GRANT USAGE ON SCHEMA public TO ${runtime};`,
		`GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ${runtime};`,
		`REVOKE UPDATE ON TABLE "audit_events", "negotiation_events" FROM ${runtime};`,
		`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${runtime};`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO ${runtime};`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${runtime};`,
	];
}

/** Exactly one row, or the check cannot be trusted (fail closed). */
async function oneRow(
	query: Query,
	sql: string,
	params: unknown[],
	what: string,
): Promise<Record<string, unknown>> {
	const rows = await query(sql, params);
	if (!Array.isArray(rows) || rows.length !== 1 || rows[0] === undefined) {
		throw new Error(`checkRuntimeRole: ${what} did not return exactly one row`);
	}
	return rows[0];
}

/** A strict boolean; null or any other shape throws (fail closed). */
function flag(row: Record<string, unknown>, column: string): boolean {
	const value = row[column];
	if (typeof value !== "boolean") {
		throw new Error(`checkRuntimeRole: ${column} is not a boolean`);
	}
	return value;
}

const ROLE_ATTRIBUTES_SQL =
	"select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls from pg_roles where rolname = $1::name";

// $1 = runtime role, $2 = owner role; both are parameters, never interpolated.
const ROLE_RELATIONS_SQL = `select
  exists (
    select 1 from pg_roles r
    where r.rolname <> $1::name
      and (r.rolsuper or r.rolcreaterole
           or r.rolname in ('pg_execute_server_program', 'pg_write_server_files', 'pg_read_server_files'))
      and pg_has_role($1::name, r.oid, 'MEMBER')
  ) as member_of_privileged,
  pg_has_role($1::name, $2::name, 'MEMBER') as member_of_owner,
  exists (
    select 1 from pg_tables where schemaname = 'public' and tableowner = $1::name
  ) as owns_tables,
  has_schema_privilege($1::name, 'public', 'CREATE') as create_on_public,
  (
    (select d.datdba from pg_database d where d.datname = current_database())
      = (select r.oid from pg_roles r where r.rolname = $1::name)
    or pg_has_role($1::name, (select n.nspowner from pg_namespace n where n.nspname = 'public'), 'MEMBER')
  ) as owns_database_or_schema`;

/**
 * Problems in the order of RoleProblem; [] when the role is safe. A role that does not
 * exist is ["not_found"] (after a version problem, if any). An unreadable version, a
 * missing owner role, a missing row or an unexpected value throws: it never returns [].
 */
export async function checkRuntimeRole(
	query: Query,
	roles: RuntimeRoles,
): Promise<RoleProblem[]> {
	validateRoles(roles);
	const problems: RoleProblem[] = [];

	const version = (
		await oneRow(
			query,
			"select current_setting('server_version_num') as v",
			[],
			"the server version",
		)
	).v;
	const versionText = typeof version === "number" ? String(version) : version;
	if (
		typeof versionText !== "string" ||
		!/^[1-9][0-9]{4,7}$/.test(versionText)
	) {
		throw new Error("checkRuntimeRole: the server version could not be read");
	}
	if (Number(versionText) < MIN_SERVER_VERSION_NUM) {
		problems.push("server_older_than_15");
	}

	const found = await query(ROLE_ATTRIBUTES_SQL, [roles.runtime_role]);
	if (!Array.isArray(found) || found.length > 1) {
		throw new Error(
			"checkRuntimeRole: the role lookup returned an unexpected shape",
		);
	}
	const attributes = found[0];
	if (attributes === undefined) return [...problems, "not_found"];

	const owner = await oneRow(
		query,
		"select exists (select 1 from pg_roles where rolname = $1::name) as found",
		[roles.owner_role],
		"the owner role lookup",
	);
	if (!flag(owner, "found")) {
		throw new Error("checkRuntimeRole: the owner role does not exist");
	}

	if (flag(attributes, "rolsuper")) problems.push("superuser");
	if (flag(attributes, "rolcreaterole")) problems.push("createrole");
	if (flag(attributes, "rolcreatedb")) problems.push("createdb");
	if (flag(attributes, "rolbypassrls")) problems.push("bypassrls");

	const relations = await oneRow(
		query,
		ROLE_RELATIONS_SQL,
		[roles.runtime_role, roles.owner_role],
		"the role relations",
	);
	for (const problem of [
		"member_of_privileged",
		"member_of_owner",
		"owns_tables",
		"create_on_public",
		"owns_database_or_schema",
	] as const) {
		if (flag(relations, problem)) problems.push(problem);
	}
	return problems;
}

/**
 * BEGIN; check (minus FIXED_BY_GRANTS) -> ROLLBACK + stage "before"; apply; full check
 * -> ROLLBACK + stage "after"; else COMMIT. Run as the owner. On a thrown error it rolls
 * back and rethrows, so no transaction is left open on any path.
 */
export async function applyRuntimeGrants(
	client: GrantQueryClient,
	roles: RuntimeRoles,
): Promise<GrantOutcome> {
	// Validates both names before anything is sent.
	const statements = runtimeRoleStatements(roles);
	if (statements.length !== 7) {
		throw new Error("applyRuntimeGrants: expected exactly seven statements");
	}
	const query: Query = async (sql, params) =>
		(await client.query(sql, params)).rows;

	await client.query("BEGIN");
	try {
		const before = (await checkRuntimeRole(query, roles)).filter(
			(problem) => !FIXED_BY_GRANTS.includes(problem),
		);
		if (before.length > 0) {
			await client.query("ROLLBACK");
			return { ok: false, stage: "before", problems: before };
		}
		for (const statement of statements) await client.query(statement);
		const after = await checkRuntimeRole(query, roles);
		if (after.length > 0) {
			await client.query("ROLLBACK");
			return { ok: false, stage: "after", problems: after };
		}
		await client.query("COMMIT");
		return { ok: true, statements: 7 };
	} catch (error) {
		// Outside a transaction ROLLBACK is only a warning, so it is always safe to send.
		await client.query("ROLLBACK").catch(() => undefined);
		throw error;
	}
}

const CONNECT_TIMEOUT_MS = 10_000;

/**
 * One real PostgreSQL connection for `pnpm db:grant-runtime` (the `pg` package stays
 * out of src/cli). The connection string is never logged; errors keep the driver's own
 * shape, and the command prints only their code.
 */
export async function connectGrantClient(
	connectionString: string,
): Promise<GrantQueryClient & { end(): Promise<void> }> {
	const client = new pg.Client({
		connectionString,
		connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
	});
	// A dropped connection fails the pending query; without a listener it would crash
	// the process with a message that can name the host.
	client.on("error", () => undefined);
	try {
		await client.connect();
	} catch (error) {
		await client.end().catch(() => undefined);
		throw error;
	}
	return {
		query: async (text, values) => {
			const result = await client.query(text, values);
			return { rows: result.rows as Record<string, unknown>[] };
		},
		end: () => client.end(),
	};
}
