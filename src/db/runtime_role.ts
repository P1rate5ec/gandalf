import pg from "pg";
import {
	checkRuntimeRole,
	type RoleProblem,
	type RuntimeRoles,
	validateRoles,
} from "./runtime_role_check.js";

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
	| { ok: true; statements: 7 }
	| { ok: false; stage: "before" | "after"; problems: RoleProblem[] };

export interface GrantQueryClient {
	query(
		text: string,
		values?: unknown[],
	): Promise<{ rows: Record<string, unknown>[] }>;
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
		`REVOKE UPDATE ON TABLE public."audit_events", public."negotiation_events" FROM ${runtime};`,
		`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${runtime};`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO ${runtime};`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${runtime};`,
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
	if (statements.length !== 7) {
		throw new Error("applyRuntimeGrants: expected exactly seven statements");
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
