/**
 * The runtime-role checker (Task 6, amendment 2). It answers one question: can this role,
 * or any role it can become, weaken the append-only audit trail? Kept apart from
 * runtime_role.ts (the grant statements and the command's transaction) for size; import
 * everything from runtime_role.ts.
 *
 * Every role name is a bind parameter. Every catalog object and function is qualified with
 * pg_catalog, so a decoy schema on the caller's search_path cannot answer for them. A
 * missing row, a NULL or an unexpected shape throws: the checker never returns [] by default.
 */

/** PostgreSQL 15: the first release where the database owner owns `public`. */
export const MIN_SERVER_VERSION_NUM = 150000;
/** PostgreSQL 17: the MAINTAIN privilege and the pg_maintain role. */
const MAINTAIN_SERVER_VERSION_NUM = 170000;

/**
 * The tables no runtime role may touch at all, not even read (review M1, 2026-12-13): the owner's
 * paired phones and their pairing codes. A digest read there is a step from the public world into
 * the owner's (invariant 1). Every table whose name starts with this, a new one included.
 */
export const NO_ACCESS_PREFIX = "owner_agent_phone_";

/**
 * What the public role (the processes a stranger reaches) may not touch at all, not even read
 * (review F-2 of 2026-12-13, D-161): the owner's connection drafts and invoices (reply bodies,
 * customer names and addresses, amounts), the message ids read from his mailbox, his routines and
 * their results, and what was learned of his writing style. No public process reads them (traced
 * 2026-12-13, docs/database_roles.md); the office role reads and writes them. `connections` and
 * `connection_busy` stay readable: booking reads the calendar's busy times (D-157).
 */
export const PUBLIC_NO_ACCESS_NAMES = [
	"connection_drafts",
	"connection_invoices",
	"connection_seen",
	// A job's checklist, its templates and the time worked (lane jobsched, D-185, D-186).
	"owner_job_checklist_items",
	"owner_job_checklist_templates",
	// The owner's job notes (lane field, D-168): his words about a customer's job.
	"owner_job_notes",
	"owner_job_time_entries",
	"owner_routine_runs",
	"owner_routines",
	// D-167: the weekly brief's day and time.
	"weekly_brief_settings",
] as const;
/**
 * As above, by prefix, so a new style table is covered without a list; `business_review` (D-167):
 * the Google reviews read and the replies waiting for the owner's yes.
 */
export const PUBLIC_NO_ACCESS_PREFIXES = [
	"writing_style_",
	"business_review",
] as const;

/**
 * The only tables a runtime role may DELETE from, and only the office kind (FL-227, D-162): what
 * the admin and `pnpm deliver --approve` delete as the office role, traced 2026-12-13 by an import
 * walk from admin_server, clock, deliver, seed and negotiation_policy. Read now replaces busy
 * times and invoices and purges decided drafts and unseen invoices after 30 days; Turn off,
 * narrowing and Disconnect forget what was read (`connection_seen` with Gmail); the style page's
 * reset and every learned observation's trimming delete `writing_style_observations`. By exact
 * name, never by prefix: a new table gets no DELETE without a decision. DELETE elsewhere, and
 * TRUNCATE, TRIGGER and REFERENCES anywhere, stay `excess_table_privileges`; a public role holding
 * DELETE on one of these is `deletes_office_records`.
 */
export const OFFICE_DELETE_TABLES = [
	// D-167: Turn off, narrowing and Disconnect of Google reviews forget what was read.
	"business_review_replies",
	"business_reviews",
	"connection_busy",
	"connection_drafts",
	"connection_invoices",
	"connection_seen",
	"writing_style_observations",
] as const;

/**
 * "public" is the role of the processes a stranger reaches. "office" is that of the inspection
 * UI, which writes the owner's records but never the owner agent's, and which must not own the
 * tables either (an owner can switch the append-only triggers off).
 */
export type RuntimeKind = "public" | "office";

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
	| "replication"
	| "member_of_privileged"
	| "member_of_owner"
	| "owns_tables"
	| "owns_objects"
	| "create_on_public"
	| "create_on_database"
	| "owns_database_or_schema"
	| "excess_table_privileges"
	| "can_set_replication_role"
	| "unsafe_default_privileges"
	| "reads_phone_secrets"
	| "reads_owner_records"
	| "deletes_office_records"
	| "append_only_triggers_not_enabled"
	| "not_found";

/** The owner role passed to the checker does not exist (not a RoleProblem of the runtime role). */
export class OwnerRoleNotFoundError extends Error {
	constructor() {
		super("the owner role does not exist");
		this.name = "OwnerRoleNotFoundError";
	}
}

export type Query = (
	sql: string,
	params: unknown[],
) => Promise<Record<string, unknown>[]>;

/** ROLE_NAME, and not `pg_` (reserved for predefined roles). */
export function isAllowedRoleName(name: unknown): name is string {
	return (
		typeof name === "string" && ROLE_NAME.test(name) && !name.startsWith("pg_")
	);
}

/**
 * Both names must be allowed and differ. GRANT statements cannot take parameters, so this
 * check is what keeps a role name from becoming SQL.
 */
export function validateRoles(roles: RuntimeRoles): void {
	for (const [slot, name] of [
		["runtime_role", roles.runtime_role],
		["owner_role", roles.owner_role],
	] as const) {
		if (!isAllowedRoleName(name)) {
			throw new Error(
				`${slot} is not a valid role name (lower-case letters, digits and _, at most 63 characters, not starting with pg_)`,
			);
		}
	}
	if (roles.runtime_role === roles.owner_role) {
		throw new Error("runtime_role and owner_role must be different roles");
	}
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

const VERSION_SQL =
	"select pg_catalog.current_setting('server_version_num') as v";

const ROLE_ATTRIBUTES_SQL = `select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication
  from pg_catalog.pg_roles where rolname = $1::pg_catalog.name`;

const OWNER_EXISTS_SQL = `select exists (
  select 1 from pg_catalog.pg_roles where rolname = $1::pg_catalog.name
) as found`;

/**
 * The append-only triggers, as src/db/migrations/0001_constraints_and_triggers.sql creates
 * them (lines 24-38). Task 3b Part C: each must exist on its public table in state A
 * (ENABLE ALWAYS, migration 0005, so it fires whatever session_replication_role is) and run
 * public.reject_append_only_change, compared by oid (a same-named function in another
 * schema is another function). O (origin only), R and D are problems. Fix round 1: no WHEN
 * condition (tgqual null) and exactly the tgtype 0001 creates: 27 for the row triggers
 * (ROW 1 + BEFORE 2 + DELETE 8 + UPDATE 16), 34 for the statement ones (BEFORE 2 +
 * TRUNCATE 32). Fix round 2: no column list (tgattr empty).
 */
const APPEND_ONLY_TRIGGERS = `values
  ('audit_events'::pg_catalog.name, 'audit_events_append_only'::pg_catalog.name, 27::pg_catalog.int2),
  ('audit_events', 'audit_events_no_truncate', 34),
  ('negotiation_events', 'negotiation_events_append_only', 27),
  ('negotiation_events', 'negotiation_events_no_truncate', 34)`;
const APPEND_ONLY_TRIGGER_COUNT = 4;

/**
 * One row of booleans. $1 = runtime role, $2 = owner role. "m" is every member role: the
 * runtime role and every role it is a member of, with or without inheritance (MEMBER, so
 * also roles only reachable by SET ROLE). The fragments that depend on the server version
 * are constants chosen in code, never input.
 */
function relationsSql(version: number): string {
	const maintain =
		version >= MAINTAIN_SERVER_VERSION_NUM
			? " or pg_catalog.has_table_privilege(m.oid, c.oid, 'MAINTAIN')"
			: "";
	// has_parameter_privilege exists from PostgreSQL 15; an older server is already refused.
	const setReplicationRole =
		version >= MIN_SERVER_VERSION_NUM
			? "exists (select 1 from m where pg_catalog.has_parameter_privilege(m.oid, 'session_replication_role', 'SET'))"
			: "false";
	return `with m as (
  select r.oid, r.rolname, r.rolsuper, r.rolcreaterole, r.rolreplication, r.rolbypassrls
  from pg_catalog.pg_roles r
  where pg_catalog.pg_has_role($1::pg_catalog.name, r.oid, 'MEMBER')
), db as (
  select d.oid, d.datdba from pg_catalog.pg_database d
  where d.datname = pg_catalog.current_database()
), pub as (
  select n.oid, n.nspowner from pg_catalog.pg_namespace n where n.nspname = 'public'
), owner_role as (
  select r.oid from pg_catalog.pg_roles r where r.rolname = $2::pg_catalog.name
), predefined as (
  -- Member roles created by initdb (oid < 16384: the bootstrap superuser and the predefined
  -- roles). Being pinned, they get no pg_shdepend rows, so their ownership is read from the
  -- owner columns instead. pg_database_owner owns public by design; the owner role is
  -- excluded as in the pg_shdepend sweep.
  select m.oid from m
  where m.oid < 16384::pg_catalog.oid
    and m.rolname <> 'pg_database_owner'
    and m.oid not in (select owner_role.oid from owner_role)
), user_ns as (
  -- Every schema except the system ones: pg_catalog, information_schema, pg_toast, and the
  -- per-session pg_temp_N / pg_toast_temp_N schemas (owned by the bootstrap superuser, and
  -- holding only other sessions' short-lived temporary objects).
  select n.oid, n.nspowner from pg_catalog.pg_namespace n
  where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
    and n.nspname not like 'pg\\_temp\\_%'
    and n.nspname not like 'pg\\_toast\\_temp\\_%'
)
select
  exists (
    select 1 from m
    where m.rolname <> $1::pg_catalog.name
      and (m.rolsuper or m.rolcreaterole or m.rolreplication or m.rolbypassrls
           or m.rolname in ('pg_execute_server_program', 'pg_write_server_files',
                            'pg_read_server_files', 'pg_write_all_data', 'pg_maintain',
                            'pg_create_subscription'))
  ) as member_of_privileged,
  pg_catalog.pg_has_role($1::pg_catalog.name, $2::pg_catalog.name, 'MEMBER') as member_of_owner,
  exists (
    select 1 from pg_catalog.pg_tables
    where schemaname = 'public' and tableowner = $1::pg_catalog.name
  ) as owns_tables,
  exists (
    select 1 from pg_catalog.pg_shdepend s
    where s.deptype = 'o'
      and s.dbid = (select db.oid from db)
      and s.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass
      and s.refobjid in (select m.oid from m)
      and s.refobjid not in (select owner_role.oid from owner_role)
  ) or exists (
    select 1 from predefined p
    where exists (select 1 from user_ns n where n.nspowner = p.oid)
      or exists (select 1 from pg_catalog.pg_class c
                 where c.relowner = p.oid and c.relnamespace in (select n.oid from user_ns n))
      or exists (select 1 from pg_catalog.pg_proc f
                 where f.proowner = p.oid and f.pronamespace in (select n.oid from user_ns n))
      or exists (select 1 from pg_catalog.pg_type t
                 where t.typowner = p.oid and t.typnamespace in (select n.oid from user_ns n))
  ) as owns_objects,
  exists (
    select 1 from m where pg_catalog.has_schema_privilege(m.oid, (select pub.oid from pub), 'CREATE')
  ) as create_on_public,
  exists (
    select 1 from m where pg_catalog.has_database_privilege(m.oid, (select db.oid from db), 'CREATE')
  ) as create_on_database,
  (
    (select db.datdba from db) = (select r.oid from pg_catalog.pg_roles r where r.rolname = $1::pg_catalog.name)
    or pg_catalog.pg_has_role($1::pg_catalog.name, (select pub.nspowner from pub), 'MEMBER')
  ) as owns_database_or_schema,
  exists (
    select 1 from m cross join pg_catalog.pg_class c
    where c.relnamespace = (select pub.oid from pub)
      and c.relkind in ('r', 'p')
      and (pg_catalog.has_table_privilege(m.oid, c.oid, 'TRUNCATE, TRIGGER')
           -- DELETE on the office's own tables is judged below, by kind (D-162).
           or (pg_catalog.has_table_privilege(m.oid, c.oid, 'DELETE')
               and not (c.relname::pg_catalog.text = any ($5::pg_catalog.text[])))
           or pg_catalog.has_any_column_privilege(m.oid, c.oid, 'REFERENCES')
           or (c.relname in ('audit_events', 'negotiation_events')
               and (pg_catalog.has_any_column_privilege(m.oid, c.oid, 'UPDATE')${maintain})))
  ) as excess_table_privileges,
  ${setReplicationRole} as can_set_replication_role,
  exists (
    select 1 from pg_catalog.pg_default_acl a
    cross join lateral pg_catalog.aclexplode(a.defaclacl) x
    where a.defaclobjtype = 'r'
      and (a.defaclnamespace = 0::pg_catalog.oid or a.defaclnamespace = (select pub.oid from pub))
      and x.privilege_type in ('DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES')
      -- grantee 0 is PUBLIC; it is never looked up as a role.
      and (x.grantee = 0::pg_catalog.oid or x.grantee in (select m.oid from m))
  ) as unsafe_default_privileges,
  exists (
    select 1 from m cross join pg_catalog.pg_class c
    where c.relnamespace = (select pub.oid from pub)
      and c.relkind in ('r', 'p')
      and pg_catalog.starts_with(c.relname::pg_catalog.text, '${NO_ACCESS_PREFIX}')
      and (pg_catalog.has_table_privilege(m.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
           or pg_catalog.has_any_column_privilege(m.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
  ) as reads_phone_secrets,
  exists (
    select 1 from m cross join pg_catalog.pg_class c
    where c.relnamespace = (select pub.oid from pub)
      and c.relkind in ('r', 'p')
      and (c.relname::pg_catalog.text = any ($3::pg_catalog.text[])
           or exists (select 1 from pg_catalog.unnest($4::pg_catalog.text[]) as p(prefix)
                      where pg_catalog.starts_with(c.relname::pg_catalog.text, p.prefix)))
      and (pg_catalog.has_table_privilege(m.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
           or pg_catalog.has_any_column_privilege(m.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
  ) as reads_owner_records,
  exists (
    -- The office's DELETE tables for a public role, none for an office one.
    select 1 from m cross join pg_catalog.pg_class c
    where c.relnamespace = (select pub.oid from pub)
      and c.relkind in ('r', 'p')
      and c.relname::pg_catalog.text = any ($6::pg_catalog.text[])
      and pg_catalog.has_table_privilege(m.oid, c.oid, 'DELETE')
  ) as deletes_office_records,
  (
    select pg_catalog.count(*) from pg_catalog.pg_trigger t
    join pg_catalog.pg_class c on c.oid = t.tgrelid
    join (${APPEND_ONLY_TRIGGERS}) as e(rel, trg, typ) on c.relname = e.rel and t.tgname = e.trg
    where c.relnamespace = (select pub.oid from pub)
      and t.tgenabled = 'A'
      and t.tgtype = e.typ
      and t.tgqual is null
      -- No column list (UPDATE OF ...): an empty int2vector prints as ''. The explicit cast to
      -- text uses the type's output function; NULL (never expected) is not counted.
      and t.tgattr::pg_catalog.text = ''
      -- No such function: NULL, the trigger is not counted. Unique by name, arguments
      -- (none) and schema, so at most one row.
      and t.tgfoid = (
        select p.oid from pg_catalog.pg_proc p
        where p.pronamespace = (select pub.oid from pub)
          and p.proname = 'reject_append_only_change'
          and p.pronargs = 0
      )
  ) = ${APPEND_ONLY_TRIGGER_COUNT} as append_only_triggers_enabled`;
}

/** The relation checks, in the order of RoleProblem. */
const RELATION_PROBLEMS = [
	"member_of_privileged",
	"member_of_owner",
	"owns_tables",
	"owns_objects",
	"create_on_public",
	"create_on_database",
	"owns_database_or_schema",
	"excess_table_privileges",
	"can_set_replication_role",
	"unsafe_default_privileges",
	"reads_phone_secrets",
	"reads_owner_records",
	"deletes_office_records",
] as const satisfies readonly RoleProblem[];

/**
 * Problems in the order of RoleProblem; [] when the role is safe. `kind` says whose role it is:
 * a public one (the default, so a caller that does not say is held to the stricter rule) may not
 * touch PUBLIC_NO_ACCESS_NAMES and _PREFIXES (`reads_owner_records`) nor DELETE from OFFICE_DELETE_TABLES
 * (`deletes_office_records`); an office one may do both. A role that does not
 * exist is ["not_found"] (after a version problem, if any). A missing owner role throws
 * OwnerRoleNotFoundError. An unreadable version, a missing row, a NULL or an unexpected
 * value throws: it never returns [] by default.
 */
export async function checkRuntimeRole(
	query: Query,
	roles: RuntimeRoles,
	kind: RuntimeKind = "public",
): Promise<RoleProblem[]> {
	validateRoles(roles);
	if (kind !== "public" && kind !== "office")
		throw new Error("checkRuntimeRole: kind is public or office");
	const problems: RoleProblem[] = [];

	const raw = (await oneRow(query, VERSION_SQL, [], "the server version")).v;
	const text = typeof raw === "number" ? String(raw) : raw;
	if (typeof text !== "string" || !/^[1-9][0-9]{4,7}$/.test(text)) {
		throw new Error("checkRuntimeRole: the server version could not be read");
	}
	const version = Number(text);
	if (version < MIN_SERVER_VERSION_NUM) problems.push("server_older_than_15");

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
		OWNER_EXISTS_SQL,
		[roles.owner_role],
		"the owner role lookup",
	);
	if (!flag(owner, "found")) throw new OwnerRoleNotFoundError();

	if (flag(attributes, "rolsuper")) problems.push("superuser");
	if (flag(attributes, "rolcreaterole")) problems.push("createrole");
	if (flag(attributes, "rolcreatedb")) problems.push("createdb");
	if (flag(attributes, "rolbypassrls")) problems.push("bypassrls");
	if (flag(attributes, "rolreplication")) problems.push("replication");

	const relations = await oneRow(
		query,
		relationsSql(version),
		[
			roles.runtime_role,
			roles.owner_role,
			kind === "public" ? [...PUBLIC_NO_ACCESS_NAMES] : [],
			kind === "public" ? [...PUBLIC_NO_ACCESS_PREFIXES] : [],
			[...OFFICE_DELETE_TABLES],
			kind === "public" ? [...OFFICE_DELETE_TABLES] : [],
		],
		"the role relations",
	);
	for (const problem of RELATION_PROBLEMS) {
		if (flag(relations, problem)) problems.push(problem);
	}
	if (!flag(relations, "append_only_triggers_enabled")) {
		problems.push("append_only_triggers_not_enabled");
	}
	return problems;
}
