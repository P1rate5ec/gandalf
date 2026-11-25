import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { loadDatabaseLimits } from "../config/env.js";
import { openSession } from "./client.js";
import {
	checkRuntimeRole,
	type RoleProblem,
	type RuntimeRoles,
	validateRoles,
} from "./runtime_role_check.js";
import * as schema from "./schema.js";

/**
 * The non-owner runtime role (migration 0003, T-14, security M-4). The append-only
 * triggers bind ordinary DML only: whoever owns a table, or holds superuser, can disable
 * or drop them. The application therefore connects as a role that only reads, inserts
 * and updates; this module builds its grants and applies them as the owner, and the
 * checker (runtime_role_check.ts) refuses a role that can weaken the audit trail. See
 * docs/database_roles.md.
 */

export {
	checkRuntimeRole,
	isAllowedRoleName,
	MIN_SERVER_VERSION_NUM,
	OwnerRoleNotFoundError,
	ROLE_NAME,
	type RoleProblem,
	type RuntimeRoles,
} from "./runtime_role_check.js";

/** Problems the statements themselves fix, so they are ignored before applying. */
export const FIXED_BY_GRANTS: readonly RoleProblem[] = Object.freeze([
	"create_on_public",
] as const);

export type GrantOutcome =
	| { ok: true; statements: 8 }
	| { ok: false; stage: "before" | "after"; problems: RoleProblem[] };

export interface GrantQueryClient {
	query(
		text: string,
		values?: unknown[],
	): Promise<{ rows: Record<string, unknown>[] }>;
}

/**
 * What the grant statements below give the runtime role, as data: the one source for the
 * statements and for `pnpm preflight`, which checks a session holds them (review DR2-3).
 */
export const RUNTIME_TABLE_PRIVILEGES = ["SELECT", "INSERT", "UPDATE"] as const;
export const RUNTIME_SEQUENCE_PRIVILEGES = ["USAGE", "SELECT"] as const;
/** The append-only tables: the runtime role holds no UPDATE on them (statement 4). */
export const APPEND_ONLY_TABLES = [
	"audit_events",
	"negotiation_events",
] as const;

/**
 * The owner agent's record (what he asked, every approval, every schedule). The public brain
 * runs as the runtime role, so that role reads these tables and never writes them (statement 8,
 * a limit registered on 2026-11-24). The owner's own server connects as the owner role.
 */
export const OWNER_AGENT_PREFIX = "owner_agent_";
export const OWNER_AGENT_TABLES: readonly string[] = Object.freeze(
	Object.values(schema)
		.flatMap((table) =>
			is(table, PgTable) ? [getTableConfig(table).name] : [],
		)
		.filter((name) => name.startsWith(OWNER_AGENT_PREFIX))
		.sort(),
);

/** The eight grant statements; the first seven are copy fixed by the plan. Re-run them after every migration. */
export function runtimeRoleStatements(roles: RuntimeRoles): string[] {
	validateRoles(roles);
	const runtime = `"${roles.runtime_role}"`;
	const owner = `"${roles.owner_role}"`;
	const tables = RUNTIME_TABLE_PRIVILEGES.join(", ");
	const sequences = RUNTIME_SEQUENCE_PRIVILEGES.join(", ");
	const appendOnly = APPEND_ONLY_TABLES.map((t) => `public."${t}"`).join(", ");
	const ownerAgent = OWNER_AGENT_TABLES.map((t) => `public."${t}"`).join(", ");
	return [
		"REVOKE CREATE ON SCHEMA public FROM PUBLIC;",
		`GRANT USAGE ON SCHEMA public TO ${runtime};`,
		`GRANT ${tables} ON ALL TABLES IN SCHEMA public TO ${runtime};`,
		`REVOKE UPDATE ON TABLE ${appendOnly} FROM ${runtime};`,
		`GRANT ${sequences} ON ALL SEQUENCES IN SCHEMA public TO ${runtime};`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT ${tables} ON TABLES TO ${runtime};`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT ${sequences} ON SEQUENCES TO ${runtime};`,
		`REVOKE INSERT, UPDATE ON TABLE ${ownerAgent} FROM ${runtime};`,
	];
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
	if (statements.length !== 8) {
		throw new Error("applyRuntimeGrants: expected exactly eight statements");
	}
	const query = async (sql: string, params: unknown[]) =>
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
		return { ok: true, statements: 8 };
	} catch (error) {
		// Outside a transaction ROLLBACK is only a warning, so it is always safe to send.
		await client.query("ROLLBACK").catch(() => undefined);
		throw error;
	}
}

/**
 * One real PostgreSQL connection for `pnpm db:grant-runtime` (the `pg` package stays
 * out of src/cli). DR-7: it is the database client's bounded session (connect timeout,
 * read deadline, typed outages, cleaned errors, an error listener for its whole life),
 * under the batch profile and the limits of the environment given. The connection string
 * is never logged; the command prints only an error's code or class.
 */
export async function connectGrantClient(
	connectionString: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<GrantQueryClient & { end(): Promise<void> }> {
	const session = await openSession({
		connectionString,
		limits: loadDatabaseLimits(env),
		profile: "batch",
	});
	return {
		query: (text, values) => session.query(text, values),
		end: () => session.close(),
	};
}
