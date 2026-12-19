import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { loadDatabaseLimits } from "../config/env.js";
import { openSession } from "./client.js";
import {
	checkRuntimeRole,
	NO_ACCESS_PREFIX,
	OFFICE_DELETE_TABLES,
	PUBLIC_NO_ACCESS_NAMES,
	PUBLIC_NO_ACCESS_PREFIXES,
	type RoleProblem,
	type RuntimeKind,
	type RuntimeRoles,
	validateRoles,
} from "./runtime_role_check.js";
import * as schema from "./schema.js";

/**
 * The non-owner runtime role (migration 0003, T-14, security M-4). The append-only
 * triggers bind ordinary DML only: whoever owns a table, or holds superuser, can disable
 * or drop them. The application therefore connects as a role that only reads, inserts
 * and updates (the office role also deletes from five tables of its own, D-162); this module builds its grants and applies them as the owner, and the
 * checker (runtime_role_check.ts) refuses a role that can weaken the audit trail. See
 * docs/database_roles.md.
 */

export {
	checkRuntimeRole,
	isAllowedRoleName,
	MIN_SERVER_VERSION_NUM,
	NO_ACCESS_PREFIX,
	OFFICE_DELETE_TABLES,
	OwnerRoleNotFoundError,
	PUBLIC_NO_ACCESS_NAMES,
	PUBLIC_NO_ACCESS_PREFIXES,
	ROLE_NAME,
	type RoleProblem,
	type RuntimeKind,
	type RuntimeRoles,
} from "./runtime_role_check.js";

/** Problems the statements themselves fix, so they are ignored before applying. */
export const FIXED_BY_GRANTS: readonly RoleProblem[] = Object.freeze([
	"create_on_public",
	// Statement 9 takes it away; a role granted before 2026-12-13 holds SELECT there.
	"reads_phone_secrets",
	// Statement 9 of the public kind takes it away (review F-2, D-161), likewise.
	"reads_owner_records",
	// Statement 10 of the public kind takes it away: a role that was the office's (D-162).
	"deletes_office_records",
] as const);

/** How many statements runtimeRoleStatements builds. */
export const STATEMENT_COUNT = 10;

export type GrantOutcome =
	| { ok: true; statements: typeof STATEMENT_COUNT }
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
 * Every table the public processes write (the brain, the website, the carrier line and the
 * commands that share their role: deliver, spool:replay, calendar:link), traced from their code
 * on 2026-11-24 (docs/database_roles.md). An allow-list: every other table the schema modules
 * declare, a new one included, is read only for the runtime role (statement 8).
 */
export const PUBLIC_WRITE_TABLES = [
	"appointments",
	"audit_events",
	"buy_leads",
	"calendar_feeds",
	"call_turns",
	"calls",
	"carrier_deliveries",
	"consent_records",
	"contacts",
	// A customer's answer on an estimate's link (migration 0027, D-166): the website inserts it.
	"estimate_answers",
	"follow_up_outbox",
	"follow_up_queue",
	"follow_up_task_keys",
	"inbound_messages",
	"job_sites",
	"lead_photos",
	"leads",
	// What became of the owner's word into a live call (D-165); the requests stay read-only here.
	"live_call_request_outcomes",
	"message_opt_outs",
	"negotiation_events",
	"outbound_messages",
	"owner_alerts",
	// A payment provider's signed event (migration 0031, D-182): the carrier line writes it down,
	// once; the owner's side applies it. Pay links, outcomes, invoices and payments stay read-only here.
	"payment_provider_events",
	"pending_actions",
	"product_requests",
	"tasks",
	"tool_invocations",
	"web_inquiries",
] as const;

/**
 * Written by `pnpm deliver` alone, on the public role: the table's row rule, not its name, says
 * who may write which row (migration 0018, src/db/schema_heartbeats.ts). Not in the list above:
 * the brain, the website and the carrier line have no business here.
 */
export const WORKER_WRITE_TABLES = ["process_heartbeats"] as const;

/** Every table of every schema module (src/db/schema.ts exports them all). */
const ALL_TABLES: readonly string[] = Object.values(schema)
	.flatMap((table) => (is(table, PgTable) ? [getTableConfig(table).name] : []))
	.sort();

/** What only the owner's side writes: approvals, money, stock, policies, switches, jobs. */
export const OWNER_ONLY_TABLES: readonly string[] = Object.freeze(
	ALL_TABLES.filter(
		(name) =>
			!(PUBLIC_WRITE_TABLES as readonly string[]).includes(name) &&
			!(WORKER_WRITE_TABLES as readonly string[]).includes(name),
	),
);

/** The owner agent's record (what he asked, every approval, every schedule). */
export const OWNER_AGENT_PREFIX = "owner_agent_";

/**
 * What neither runtime kind may read or write (statement 9, review M1 of 2026-12-13): the owner's
 * paired phones and pairing codes. Only the owner role (`pnpm phone:api`, `pnpm phone:pair`) reaches
 * them. Every declared table with the prefix, so a new phone table is covered without a list.
 */
export const NO_ACCESS_TABLES: readonly string[] = Object.freeze(
	ALL_TABLES.filter((name) => name.startsWith(NO_ACCESS_PREFIX)),
);

/**
 * What the public role may not touch at all on top of the phone tables (review F-2, D-161): the
 * declared tables named in PUBLIC_NO_ACCESS_NAMES or starting with PUBLIC_NO_ACCESS_PREFIXES.
 */
export const PUBLIC_NO_ACCESS_TABLES: readonly string[] = Object.freeze(
	ALL_TABLES.filter(
		(name) =>
			(PUBLIC_NO_ACCESS_NAMES as readonly string[]).includes(name) ||
			PUBLIC_NO_ACCESS_PREFIXES.some((prefix) => name.startsWith(prefix)),
	),
);

/** The ninth statement's list for a kind: the phone tables, and for public the owner records too. */
export function noAccessTables(kind: RuntimeKind): readonly string[] {
	return kind === "office"
		? NO_ACCESS_TABLES
		: ALL_TABLES.filter(
				(name) =>
					NO_ACCESS_TABLES.includes(name) ||
					PUBLIC_NO_ACCESS_TABLES.includes(name),
			);
}

/**
 * The tenth statement's list (D-162), checked against the schema: each a declared table, none
 * append-only, none a phone table, none the owner agent's. A list that breaks this throws, so no
 * statement is built from it.
 */
export function officeDeleteTables(): readonly string[] {
	for (const name of OFFICE_DELETE_TABLES) {
		if (
			!ALL_TABLES.includes(name) ||
			(APPEND_ONLY_TABLES as readonly string[]).includes(name) ||
			NO_ACCESS_TABLES.includes(name) ||
			name.startsWith(OWNER_AGENT_PREFIX)
		)
			throw new Error(`runtimeRoleStatements: ${name} cannot be given DELETE`);
	}
	return OFFICE_DELETE_TABLES;
}

/** What the role of this kind reads and never writes: the eighth statement's list. */
export function readOnlyTables(kind: RuntimeKind): readonly string[] {
	return kind === "office"
		? OWNER_ONLY_TABLES.filter((name) => name.startsWith(OWNER_AGENT_PREFIX))
		: OWNER_ONLY_TABLES;
}

/**
 * The ten grant statements; the first seven are copy fixed by the plan. Re-run them after every
 * migration. The ninth takes everything on noAccessTables(kind) (the phone tables, and for the
 * public kind the owner records of D-161). It comes after the grants so that it wins over the third's SELECT and the default
 * privileges' SELECT on a table added since. The tenth (FL-227, D-162) gives the office kind DELETE
 * on OFFICE_DELETE_TABLES and nothing else, and takes it from the public kind (a role that was the
 * office's); it is disjoint from the ninth's tables for the office kind. No default privilege ever
 * carries DELETE.
 */
export function runtimeRoleStatements(
	roles: RuntimeRoles,
	kind: RuntimeKind = "public",
): string[] {
	validateRoles(roles);
	const runtime = `"${roles.runtime_role}"`;
	const owner = `"${roles.owner_role}"`;
	const tables = RUNTIME_TABLE_PRIVILEGES.join(", ");
	const sequences = RUNTIME_SEQUENCE_PRIVILEGES.join(", ");
	const appendOnly = APPEND_ONLY_TABLES.map((t) => `public."${t}"`).join(", ");
	const readOnly = readOnlyTables(kind)
		.map((t) => `public."${t}"`)
		.join(", ");
	const noAccess = noAccessTables(kind)
		.map((t) => `public."${t}"`)
		.join(", ");
	if (noAccess === "")
		throw new Error("runtimeRoleStatements: no phone tables are declared");
	const officeDelete = officeDeleteTables()
		.map((t) => `public."${t}"`)
		.join(", ");
	return [
		"REVOKE CREATE ON SCHEMA public FROM PUBLIC;",
		`GRANT USAGE ON SCHEMA public TO ${runtime};`,
		`GRANT ${tables} ON ALL TABLES IN SCHEMA public TO ${runtime};`,
		`REVOKE UPDATE ON TABLE ${appendOnly} FROM ${runtime};`,
		`GRANT ${sequences} ON ALL SEQUENCES IN SCHEMA public TO ${runtime};`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT ${tables} ON TABLES TO ${runtime};`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT ${sequences} ON SEQUENCES TO ${runtime};`,
		`REVOKE INSERT, UPDATE ON TABLE ${readOnly} FROM ${runtime};`,
		`REVOKE ALL ON TABLE ${noAccess} FROM ${runtime};`,
		kind === "office"
			? `GRANT DELETE ON TABLE ${officeDelete} TO ${runtime};`
			: `REVOKE DELETE ON TABLE ${officeDelete} FROM ${runtime};`,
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
	kind: RuntimeKind = "public",
): Promise<GrantOutcome> {
	// Validates both names before anything is sent.
	const statements = runtimeRoleStatements(roles, kind);
	if (statements.length !== STATEMENT_COUNT) {
		throw new Error("applyRuntimeGrants: expected exactly ten statements");
	}
	const query = async (sql: string, params: unknown[]) =>
		(await client.query(sql, params)).rows;

	await client.query("BEGIN");
	try {
		const before = (await checkRuntimeRole(query, roles, kind)).filter(
			(problem) => !FIXED_BY_GRANTS.includes(problem),
		);
		if (before.length > 0) {
			await client.query("ROLLBACK");
			return { ok: false, stage: "before", problems: before };
		}
		for (const statement of statements) await client.query(statement);
		const after = await checkRuntimeRole(query, roles, kind);
		if (after.length > 0) {
			await client.query("ROLLBACK");
			return { ok: false, stage: "after", problems: after };
		}
		await client.query("COMMIT");
		return { ok: true, statements: STATEMENT_COUNT };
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
