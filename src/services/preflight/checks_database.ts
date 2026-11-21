import type { RoleProblem } from "../../db/runtime_role_check.js";
import {
	type CheckId,
	type CheckResult,
	type PreflightMode,
	result,
} from "./report.js";

/*
 * `pnpm preflight`, checks 3 and 6: what the database reads mean. Pure deciders; the reads are
 * in db_reads.ts. Each line is reported separately: reachable, schema, role, clock.
 */

const ROLES_DOC = "docs/database_roles.md";

export type ReachFacts =
	| { readonly ok: true }
	/** `error`: the failure's class and plain code (describeFailure). `sqlstate`: when the server answered with one. */
	| { readonly ok: false; readonly error: string; readonly sqlstate?: string };

/** SQLSTATE classes with which a server that answered refuses the connection itself. */
const REFUSED_CLASSES = ["28", "3D"];

export function decideReachable(facts: ReachFacts): CheckResult {
	if (facts.ok)
		return result(
			"database.reachable",
			"pass",
			"database_reachable",
			"The database answered a read within the time limit.",
		);
	const extra = {
		details: { error: facts.error },
		runbook: "docs/runbooks/operations.md section 7",
	};
	if (REFUSED_CLASSES.some((c) => facts.sqlstate?.startsWith(c)))
		return result(
			"database.reachable",
			"fail",
			"database_refused_connection",
			"The server answered and refused this connection (the login or the database name in DATABASE_URL).",
			extra,
		);
	return result(
		"database.reachable",
		"fail",
		"database_unavailable",
		"The database did not answer a read.",
		extra,
	);
}

export interface SchemaFacts {
	/** The schema gate's list (src/db/schema_check.ts): names of the code's own schema. */
	readonly missing: readonly string[];
	/** Columns of schema public this session can see, and tables the catalog lists there. */
	readonly visible_columns: number;
	readonly public_tables: number;
}

/** `max`: how many names are listed (MAX_MISSING of src/cli/open_database.ts). */
export function decideSchema(facts: SchemaFacts, max: number): CheckResult {
	if (facts.missing.length === 0)
		return result(
			"database.schema",
			"pass",
			"schema_matches",
			"Every table, column and enum label the code declares is in the database.",
		);
	// DR2-9: tables exist and this role sees no column of any: privileges, not migrations.
	if (facts.visible_columns === 0 && facts.public_tables > 0)
		return result(
			"database.schema",
			"fail",
			"schema_not_visible",
			"This role sees none of the tables in schema public: run pnpm db:grant-runtime as the owner role (migrating would not help).",
			{ details: { missing_total: facts.missing.length }, runbook: ROLES_DOC },
		);
	return result(
		"database.schema",
		"fail",
		"schema_behind",
		"The database schema is behind the code: run pnpm db:migrate as the owner role.",
		{
			details: {
				missing: [...facts.missing].sort().slice(0, max),
				missing_total: facts.missing.length,
			},
			runbook: "docs/runbooks/operations.md section 1",
		},
	);
}

export interface RoleFacts {
	/** The role the connected session acts as. */
	readonly current_user: string;
	readonly is_superuser: boolean;
	/** The distinct owners of the tables of schema public that src/db/schema.ts declares. */
	readonly table_owners: readonly string[];
	/** Table privileges the runtime role is granted (src/db/runtime_role.ts) that the session holds. */
	readonly grants_held: number;
	/** Those it lacks, as `table.PRIVILEGE` (and `schema public.USAGE`). */
	readonly grants_missing: readonly string[];
	/** The runtime-role checker's answer; absent when it could not be asked. */
	readonly problems?: readonly RoleProblem[];
}

const MAX_GRANTS_LISTED = 10;

/**
 * Is the connected session the runtime role: not the owner or a superuser, not able to weaken
 * the append-only tables, and holding every grant the brain needs to store a call (review
 * DR2-3)? Role names are not reported.
 */
export function decideRole(
	driver: "postgres" | "pglite",
	facts: RoleFacts,
	mode: PreflightMode,
): CheckResult {
	const line = (
		status: "fail" | "unknown" | "skipped",
		code: string,
		message: string,
		details?: Record<string, string[] | number>,
	) =>
		result("database.role", status, code, message, {
			...(details === undefined ? {} : { details }),
			runbook: ROLES_DOC,
		});
	if (driver === "pglite")
		return line(
			mode === "live" ? "fail" : "skipped",
			"embedded_database_has_one_role",
			"Not applicable: the embedded database has a single superuser role, so there is no runtime role to check.",
		);
	if (facts.table_owners.length === 0)
		return line(
			"unknown",
			"no_tables_in_schema",
			"The catalog lists none of the code's tables in schema public, so the owner role cannot be told.",
		);
	if (facts.table_owners.includes(facts.current_user))
		return line(
			"fail",
			"session_is_owner_role",
			"The connected session owns tables: it is the owner role. Connect as the runtime role; the append-only audit tables are not protected from the owner.",
		);
	if (facts.is_superuser)
		return line(
			"fail",
			"session_is_superuser",
			"The connected session is a superuser. Connect as the runtime role; nothing protects the append-only audit tables from a superuser.",
		);
	if (facts.problems?.includes("member_of_owner"))
		return line(
			"fail",
			"session_is_member_of_owner",
			"The connected role is a member of the owner role and can act as it. Connect as a runtime role that is not.",
			{ problems: [...facts.problems] },
		);
	if (facts.grants_held === 0)
		return line(
			"fail",
			"runtime_role_has_no_grants",
			"The connected role holds none of the grants the brain needs: no call could be stored. Run pnpm db:grant-runtime as the owner role.",
			{ missing_total: facts.grants_missing.length },
		);
	if (facts.grants_missing.length > 0)
		return line(
			"fail",
			"runtime_role_missing_privileges",
			"The connected role lacks grants the brain needs to store a call: re-run pnpm db:grant-runtime as the owner role.",
			{
				missing: [...facts.grants_missing].sort().slice(0, MAX_GRANTS_LISTED),
				missing_total: facts.grants_missing.length,
			},
		);
	if (facts.table_owners.length > 1)
		return line(
			"unknown",
			"several_table_owners",
			"The tables in schema public have more than one owner, so the owner role cannot be told.",
		);
	if (facts.problems === undefined)
		return line(
			"unknown",
			"role_names_not_checkable",
			"The runtime-role check could not be asked about these role names.",
		);
	if (facts.problems.length > 0)
		return line(
			"fail",
			"runtime_role_unsafe",
			"The connected role can weaken the append-only audit tables: re-run pnpm db:grant-runtime as the owner role.",
			{ problems: [...facts.problems] },
		);
	return result(
		"database.role",
		"pass",
		"session_is_runtime_role",
		"The connected session is not the owner role or a superuser, passes the runtime-role check, and holds every grant the brain needs.",
	);
}

/** How far two clocks, or a stored start time and now, may differ before it is reported. */
export const CLOCK_TOLERANCE_MS = 5_000;

export interface ClockFacts {
	/** The process clock just before and just after the read (UTC milliseconds). */
	readonly before_ms: number;
	readonly after_ms: number;
	/** The database server's clock during the read. */
	readonly database_now_ms: number;
	/** The newest `started_at` of a call that is not simulated; null when there is none. */
	readonly newest_call_ms: number | null;
}

/**
 * CR2-2: a call stamped in the future counts against every caller's cap until real time
 * passes it. Read-only, this can see two things: a stored call that starts after now, and a
 * database clock that differs from this process's. It cannot see a jump that came and went
 * without a call, or a clock that is wrong on both sides alike. Simulated rows are not looked
 * at: the caps do not count them (src/services/spend_caps.ts; review DR2-5).
 */
export function decideClock(facts: ClockFacts): CheckResult {
	const { before_ms, after_ms, database_now_ms, newest_call_ms } = facts;
	const finite = [before_ms, after_ms, database_now_ms].every(Number.isFinite);
	if (
		!finite ||
		after_ms < before_ms ||
		(newest_call_ms !== null && !Number.isFinite(newest_call_ms))
	)
		return result(
			"database.clock",
			"unknown",
			"clock_not_readable",
			"The clocks could not be compared.",
		);
	if (newest_call_ms !== null && newest_call_ms > after_ms + CLOCK_TOLERANCE_MS)
		return result(
			"database.clock",
			"fail",
			"stored_call_in_future",
			"The newest stored call starts in the future: the clock jumped, and such rows count against every caller's cap until real time passes them (CR2-2).",
			{ runbook: "docs/runbooks/operations.md section 6b" },
		);
	// The database's instant was taken between `before` and `after`; only what lies outside counts.
	const difference = Math.max(
		before_ms - database_now_ms,
		database_now_ms - after_ms,
		0,
	);
	if (difference > CLOCK_TOLERANCE_MS)
		return result(
			"database.clock",
			"warn",
			"database_clock_differs",
			"The database server's clock and this computer's clock differ: keep both with the usual time service.",
			{
				details: { difference_seconds: Math.round(difference / 1000) },
				runbook: "docs/runbooks/operations.md section 6b",
			},
		);
	return result(
		"database.clock",
		"pass",
		"clocks_agree",
		"The database clock agrees with this computer's clock, and no stored call starts in the future.",
	);
}

/**
 * The database lines that were not attempted. The embedded database is `skipped` by design
 * (a failure before a real call, DR2-6); an unreachable database leaves them `unknown`.
 */
export function notRun(
	ids: readonly CheckId[],
	reason: "database_unreachable" | "embedded_database_not_opened",
	mode: PreflightMode,
): CheckResult[] {
	return ids.map((id) =>
		reason === "database_unreachable"
			? result(
					id,
					"unknown",
					reason,
					"Not checked: the database did not answer the reachability read.",
				)
			: result(
					id,
					mode === "live" ? "fail" : "skipped",
					reason,
					"Not checked by design: the embedded database is not opened by this command (it is a single-process database, and opening it writes to it).",
				),
	);
}
