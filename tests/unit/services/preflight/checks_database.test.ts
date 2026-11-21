// pnpm preflight, checks 3 and 6: what the database reads mean. Pure deciders: reachable,
// schema (the schema gate's list), the session's role (owner, superuser, the runtime-role
// checker's problems, the grants the brain needs), the clocks.
import { describe, expect, test } from "vitest";
import {
	CLOCK_TOLERANCE_MS,
	decideClock,
	decideReachable,
	decideRole,
	decideSchema,
	notRun,
	type RoleFacts,
} from "../../../../src/services/preflight/checks_database.js";

describe("decideReachable", () => {
	test("pass", () => {
		expect(decideReachable({ ok: true })).toMatchObject({
			id: "database.reachable",
			status: "pass",
			code: "database_reachable",
		});
	});
	test("fail with the class and code", () => {
		const got = decideReachable({
			ok: false,
			error: "DatabaseUnavailableError (connect_failed)",
		});
		expect(got.status).toBe("fail");
		expect(got.code).toBe("database_unavailable");
		expect(got.details).toEqual({
			error: "DatabaseUnavailableError (connect_failed)",
		});
	});
	test.each([
		["3D000", "database_refused_connection"],
		["28000", "database_refused_connection"],
		["28P01", "database_refused_connection"],
		["57P03", "database_unavailable"],
		["08006", "database_unavailable"],
	])("SQLSTATE %s is %s", (sqlstate, code) => {
		const got = decideReachable({
			ok: false,
			error: `DatabaseError (${sqlstate})`,
			sqlstate,
		});
		expect(got.status).toBe("fail");
		expect(got.code).toBe(code);
	});
});

describe("decideSchema", () => {
	const seen = { visible_columns: 180, public_tables: 16 };
	test("pass when nothing is missing", () => {
		expect(decideSchema({ missing: [], ...seen }, 10)).toMatchObject({
			id: "database.schema",
			status: "pass",
			code: "schema_matches",
		});
	});
	test("fail with up to `max` names, sorted, and the full count", () => {
		const missing = Array.from(
			{ length: 12 },
			(_, i) => `t.c${String(11 - i).padStart(2, "0")}`,
		);
		const got = decideSchema({ missing, ...seen }, 3);
		expect(got.status).toBe("fail");
		expect(got.code).toBe("schema_behind");
		expect(got.details).toEqual({
			missing: ["t.c00", "t.c01", "t.c02"],
			missing_total: 12,
		});
		expect(got.runbook).toBe("docs/runbooks/operations.md section 1");
	});
	test("tables exist and none is visible: the cure is the grants, not a migration (DR2-9)", () => {
		const got = decideSchema(
			{ missing: ["a.b", "c.d"], visible_columns: 0, public_tables: 16 },
			10,
		);
		expect(got.status).toBe("fail");
		expect(got.code).toBe("schema_not_visible");
		expect(got.message).toContain("pnpm db:grant-runtime");
		expect(got.message).not.toContain("run pnpm db:migrate");
		expect(got.details).toEqual({ missing_total: 2 });
		expect(got.runbook).toBe("docs/database_roles.md");
	});
	test("an empty database (no tables at all) is behind, not invisible", () => {
		expect(
			decideSchema(
				{ missing: ["a.b"], visible_columns: 0, public_tables: 0 },
				10,
			).code,
		).toBe("schema_behind");
	});
});

describe("decideRole", () => {
	const good: RoleFacts = {
		current_user: "nick_runtime",
		is_superuser: false,
		table_owners: ["nick_owner"],
		grants_held: 47,
		grants_missing: [],
		problems: [],
	};
	const role = (
		over: Partial<RoleFacts>,
		mode: "default" | "live" = "default",
	) => decideRole("postgres", { ...good, ...over }, mode);

	test("the embedded database has one role: skipped by design, a failure before a real call", () => {
		expect(decideRole("pglite", good, "default")).toMatchObject({
			status: "skipped",
			code: "embedded_database_has_one_role",
		});
		expect(decideRole("pglite", good, "live").status).toBe("fail");
	});
	test("pass when it is no owner or superuser, the checker finds nothing and every grant is held", () => {
		const got = role({});
		expect(got).toMatchObject({
			id: "database.role",
			status: "pass",
			code: "session_is_runtime_role",
		});
		expect(JSON.stringify(got)).not.toContain("nick_");
	});
	test("fail when the session owns the tables", () => {
		expect(role({ current_user: "nick_owner" })).toMatchObject({
			status: "fail",
			code: "session_is_owner_role",
		});
		expect(role({ current_user: "a", table_owners: ["a", "b"] }).code).toBe(
			"session_is_owner_role",
		);
	});
	test("fail for a superuser, with advice that can help (not the grants command)", () => {
		const got = role({ is_superuser: true, problems: ["superuser"] });
		expect(got).toMatchObject({ status: "fail", code: "session_is_superuser" });
		expect(got.message).toContain("Connect as the runtime role");
		expect(got.message).not.toContain("db:grant-runtime");
	});
	test("fail for a member of the owner role", () => {
		const got = role({ problems: ["member_of_owner", "create_on_public"] });
		expect(got).toMatchObject({
			status: "fail",
			code: "session_is_member_of_owner",
		});
		expect(got.details).toEqual({
			problems: ["member_of_owner", "create_on_public"],
		});
	});
	test("fail when no grant at all is held", () => {
		const got = role({
			grants_held: 0,
			grants_missing: ["calls.INSERT", "calls.SELECT"],
		});
		expect(got).toMatchObject({
			status: "fail",
			code: "runtime_role_has_no_grants",
		});
		expect(got.details).toEqual({ missing_total: 2 });
	});
	test("fail naming the missing table privileges, ten at most, with the total", () => {
		const got = role({ grants_missing: ["calls.UPDATE", "calls.INSERT"] });
		expect(got).toMatchObject({
			status: "fail",
			code: "runtime_role_missing_privileges",
		});
		expect(got.details).toEqual({
			missing: ["calls.INSERT", "calls.UPDATE"],
			missing_total: 2,
		});
		const many = role({
			grants_missing: Array.from(
				{ length: 14 },
				(_, i) => `t${String(i).padStart(2, "0")}.INSERT`,
			),
		});
		expect(many.details?.missing).toHaveLength(10);
		expect(many.details?.missing_total).toBe(14);
	});
	test("missing grants are a failure even when the checker could not be asked", () => {
		const { problems: _none, ...unasked } = good;
		expect(
			decideRole(
				"postgres",
				{ ...unasked, grants_missing: ["calls.INSERT"] },
				"default",
			).status,
		).toBe("fail");
	});
	test("fail listing the checker's problems", () => {
		const got = role({ problems: ["excess_table_privileges"] });
		expect(got).toMatchObject({ status: "fail", code: "runtime_role_unsafe" });
		expect(got.details).toEqual({ problems: ["excess_table_privileges"] });
	});
	test("unknown when the catalog lists no table", () => {
		expect(role({ table_owners: [] })).toMatchObject({
			status: "unknown",
			code: "no_tables_in_schema",
		});
	});
	test("unknown when the tables have several owners", () => {
		expect(role({ table_owners: ["a", "b"] })).toMatchObject({
			status: "unknown",
			code: "several_table_owners",
		});
	});
	test("unknown when the checker was not asked (a role name it cannot take)", () => {
		const { problems: _none, ...unasked } = good;
		expect(decideRole("postgres", unasked, "default")).toMatchObject({
			status: "unknown",
			code: "role_names_not_checkable",
		});
	});
});

describe("decideClock", () => {
	const T = Date.parse("2026-11-21T10:00:00.000Z");
	const facts = {
		before_ms: T,
		after_ms: T + 40,
		database_now_ms: T + 20,
		newest_call_ms: null,
	};
	test("pass when the database clock lies inside the read's own interval", () => {
		expect(decideClock(facts)).toMatchObject({
			id: "database.clock",
			status: "pass",
			code: "clocks_agree",
		});
	});
	test("pass at exactly the tolerance on either side", () => {
		expect(
			decideClock({ ...facts, database_now_ms: T - CLOCK_TOLERANCE_MS }).status,
		).toBe("pass");
		expect(
			decideClock({ ...facts, database_now_ms: T + 40 + CLOCK_TOLERANCE_MS })
				.status,
		).toBe("pass");
	});
	test("warn when the database clock is ahead or behind by more than the tolerance", () => {
		const ahead = decideClock({
			...facts,
			database_now_ms: T + 40 + CLOCK_TOLERANCE_MS + 1,
		});
		expect(ahead.status).toBe("warn");
		expect(ahead.code).toBe("database_clock_differs");
		expect(
			decideClock({ ...facts, database_now_ms: T - 3_600_000 }).details,
		).toEqual({ difference_seconds: 3600 });
	});
	test("a stored call no later than now plus the tolerance is fine", () => {
		expect(
			decideClock({ ...facts, newest_call_ms: T + 40 + CLOCK_TOLERANCE_MS })
				.status,
		).toBe("pass");
		expect(
			decideClock({ ...facts, newest_call_ms: T - 86_400_000 }).status,
		).toBe("pass");
	});
	test("fail when the newest stored call starts in the future (CR2-2)", () => {
		const got = decideClock({ ...facts, newest_call_ms: T + 86_400_000 });
		expect(got.status).toBe("fail");
		expect(got.code).toBe("stored_call_in_future");
		expect(got.runbook).toBe("docs/runbooks/operations.md section 6b");
	});
	test("the future call is reported even when the clocks differ too", () => {
		expect(
			decideClock({
				...facts,
				database_now_ms: T - 3_600_000,
				newest_call_ms: T + 86_400_000,
			}).code,
		).toBe("stored_call_in_future");
	});
	test.each([
		["database_now_ms", Number.NaN],
		["before_ms", Number.POSITIVE_INFINITY],
		["newest_call_ms", Number.NaN],
	])("unknown when %s is not a finite number", (key, value) => {
		expect(decideClock({ ...facts, [key]: value })).toMatchObject({
			status: "unknown",
			code: "clock_not_readable",
		});
	});
	test("unknown when the process clock ran backwards during the read", () => {
		expect(decideClock({ ...facts, after_ms: T - 1 }).status).toBe("unknown");
	});
});

describe("notRun", () => {
	test("an unreachable database leaves the lines unknown in both modes", () => {
		for (const mode of ["default", "live"] as const)
			expect(
				notRun(
					["database.schema", "database.role"],
					"database_unreachable",
					mode,
				).map((r) => [r.id, r.status, r.code]),
			).toEqual([
				["database.schema", "unknown", "database_unreachable"],
				["database.role", "unknown", "database_unreachable"],
			]);
	});
	test("the embedded database is skipped by design, and a failure before a real call", () => {
		const [byDefault] = notRun(
			["database.reachable"],
			"embedded_database_not_opened",
			"default",
		);
		expect(byDefault?.status).toBe("skipped");
		expect(byDefault?.message).toContain("by design");
		const [live] = notRun(
			["database.reachable"],
			"embedded_database_not_opened",
			"live",
		);
		expect(live?.status).toBe("fail");
	});
});
