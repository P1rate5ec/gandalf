import type { RoleProblem } from "../../db/runtime_role_check.js";
import type { ReadinessResult } from "../readiness.js";
import { type CheckId, type CheckResult, result } from "./report.js";

/*
 * `pnpm doctor`, checks 3 and 6: what the database reads mean. Pure deciders; the reads are in
 * db_reads.ts. Each line is reported separately: reachable, schema, role, clock.
 */

export function decideReachable(readiness: ReadinessResult): CheckResult {
	if (readiness.ok)
		return result(
			"database.reachable",
			"pass",
			"database_reachable",
			"The database answered a read within the time limit.",
		);
	return result(
		"database.reachable",
		"fail",
		"database_unavailable",
		"The database did not answer a read.",
		{
			details: { error: readiness.error_class },
			runbook: "docs/runbooks/operations.md section 7",
		},
	);
}

const MAX_MISSING = 10;

/** `missing` is the schema gate's list (src/db/schema_check.ts): names of the code's own schema. */
export function decideSchema(missing: readonly string[]): CheckResult {
	if (missing.length === 0)
		return result(
			"database.schema",
			"pass",
			"schema_matches",
			"Every table, column and enum label the code declares is in the database.",
		);
	return result(
		"database.schema",
		"fail",
		"schema_behind",
		"The database schema is behind the code: run pnpm db:migrate as the owner role.",
		{
			details: {
				missing: [...missing].sort().slice(0, MAX_MISSING),
				missing_total: missing.length,
			},
			runbook: "docs/runbooks/operations.md section 1",
		},
	);
}

export interface RoleFacts {
	/** The role the connected session acts as. */
	readonly current_user: string;
	/** The distinct owners of the tables in schema `public`. */
	readonly table_owners: readonly string[];
	/** The runtime-role checker's answer; absent when it could not be asked. */
	readonly problems?: readonly RoleProblem[];
}

const ROLES_DOC = "docs/database_roles.md";

/** Is the connected session the runtime role, and not the owner? Role names are not reported. */
export function decideRole(
	driver: "postgres" | "pglite",
	facts: RoleFacts,
): CheckResult {
	const unknown = (code: string, message: string) =>
		result("database.role", "unknown", code, message, { runbook: ROLES_DOC });
	if (driver === "pglite")
		return unknown(
			"embedded_database_has_one_role",
			"The embedded database has a single superuser role: there is no runtime role to check.",
		);
	if (facts.table_owners.length === 0)
		return unknown(
			"no_tables_visible",
			"The session sees no table in schema public, so the owner role cannot be told.",
		);
	if (facts.table_owners.includes(facts.current_user))
		return result(
			"database.role",
			"fail",
			"session_is_owner_role",
			"The connected session owns tables: it is the owner role, not the runtime role. The append-only audit tables are not protected from it.",
			{ runbook: ROLES_DOC },
		);
	if (facts.table_owners.length > 1)
		return unknown(
			"several_table_owners",
			"The tables in schema public have more than one owner, so the owner role cannot be told.",
		);
	if (facts.problems === undefined)
		return unknown(
			"role_names_not_checkable",
			"The runtime-role check could not be asked about these role names.",
		);
	if (facts.problems.length > 0)
		return result(
			"database.role",
			"fail",
			"runtime_role_unsafe",
			"The connected role can weaken the append-only audit tables: re-run pnpm db:grant-runtime as the owner role.",
			{ details: { problems: [...facts.problems] }, runbook: ROLES_DOC },
		);
	return result(
		"database.role",
		"pass",
		"session_is_runtime_role",
		"The connected session is not the owner role and passes the runtime-role check.",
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
	/** The newest `calls.started_at`; null when no call is stored. */
	readonly newest_call_ms: number | null;
}

/**
 * CR2-2: a call stamped in the future counts against every caller's cap until real time
 * passes it. Read-only, this can see two things: a stored call that starts after now, and a
 * database clock that differs from this process's. It cannot see a jump that came and went
 * without a call, or a clock that is wrong on both sides alike.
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

const NOT_RUN = {
	database_unreachable:
		"Not checked: the database did not answer the reachability read.",
	embedded_database_not_opened:
		"Not checked: the embedded database is not opened by this command (it is a single-process database, and opening it writes to it).",
} as const;

/** The database lines that were not attempted, each `unknown` with the reason. */
export function notRun(
	ids: readonly CheckId[],
	reason: keyof typeof NOT_RUN,
): CheckResult[] {
	return ids.map((id) => result(id, "unknown", reason, NOT_RUN[reason]));
}
