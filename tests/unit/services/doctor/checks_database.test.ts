// pnpm doctor, checks 3 and 6: what the database reads mean. Pure deciders: reachable, schema
// (the schema gate's list), the session's role (the runtime-role checker's problems), the clocks.
import { describe, expect, test } from "vitest";
import {
	CLOCK_TOLERANCE_MS,
	decideClock,
	decideReachable,
	decideRole,
	decideSchema,
	notRun,
} from "../../../../src/services/doctor/checks_database.js";

describe("decideReachable", () => {
	test("pass", () => {
		expect(decideReachable({ ok: true })).toMatchObject({
			id: "database.reachable",
			status: "pass",
			code: "database_reachable",
		});
	});
	test("fail with the error class only", () => {
		const got = decideReachable({
			ok: false,
			code: "database_unavailable",
			error_class: "DatabaseUnavailableError",
		});
		expect(got.status).toBe("fail");
		expect(got.code).toBe("database_unavailable");
		expect(got.details).toEqual({ error: "DatabaseUnavailableError" });
	});
});

describe("decideSchema", () => {
	test("pass when nothing is missing", () => {
		expect(decideSchema([])).toMatchObject({
			id: "database.schema",
			status: "pass",
			code: "schema_matches",
		});
	});
	test("fail with up to ten names, sorted, and the full count", () => {
		const missing = Array.from(
			{ length: 12 },
			(_, i) => `t.c${String(11 - i).padStart(2, "0")}`,
		);
		const got = decideSchema(missing);
		expect(got.status).toBe("fail");
		expect(got.code).toBe("schema_behind");
		expect(got.details).toEqual({
			missing: [
				"t.c00",
				"t.c01",
				"t.c02",
				"t.c03",
				"t.c04",
				"t.c05",
				"t.c06",
				"t.c07",
				"t.c08",
				"t.c09",
			],
			missing_total: 12,
		});
		expect(got.runbook).toBe("docs/runbooks/operations.md section 1");
	});
});

describe("decideRole", () => {
	const base = { current_user: "nick_runtime", table_owners: ["nick_owner"] };
	test("the embedded database has one role: unknown, not a pass", () => {
		const got = decideRole("pglite", {
			current_user: "postgres",
			table_owners: ["postgres"],
		});
		expect(got.status).toBe("unknown");
		expect(got.code).toBe("embedded_database_has_one_role");
	});
	test("pass when the checker finds no problem", () => {
		const got = decideRole("postgres", { ...base, problems: [] });
		expect(got).toMatchObject({
			id: "database.role",
			status: "pass",
			code: "session_is_runtime_role",
		});
		expect(JSON.stringify(got)).not.toContain("nick_");
	});
	test("fail when the session owns the tables (it is the owner role)", () => {
		const got = decideRole("postgres", {
			current_user: "nick_owner",
			table_owners: ["nick_owner"],
		});
		expect(got.status).toBe("fail");
		expect(got.code).toBe("session_is_owner_role");
	});
	test("fail when the session is one of several owners", () => {
		const got = decideRole("postgres", {
			current_user: "a",
			table_owners: ["a", "b"],
		});
		expect(got.code).toBe("session_is_owner_role");
	});
	test("fail listing the checker's problems", () => {
		const got = decideRole("postgres", {
			...base,
			problems: ["superuser", "excess_table_privileges"],
		});
		expect(got.status).toBe("fail");
		expect(got.code).toBe("runtime_role_unsafe");
		expect(got.details).toEqual({
			problems: ["superuser", "excess_table_privileges"],
		});
	});
	test("unknown when no table is visible", () => {
		expect(
			decideRole("postgres", { current_user: "x", table_owners: [] }),
		).toMatchObject({
			status: "unknown",
			code: "no_tables_visible",
		});
	});
	test("unknown when the tables have several owners", () => {
		expect(
			decideRole("postgres", { current_user: "x", table_owners: ["a", "b"] }),
		).toMatchObject({
			status: "unknown",
			code: "several_table_owners",
		});
	});
	test("unknown when the checker was not run (a role name it cannot take)", () => {
		expect(decideRole("postgres", base)).toMatchObject({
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
	test("one unknown line per id with the given reason", () => {
		const got = notRun(
			["database.schema", "database.role"],
			"database_unreachable",
		);
		expect(got.map((r) => [r.id, r.status, r.code])).toEqual([
			["database.schema", "unknown", "database_unreachable"],
			["database.role", "unknown", "database_unreachable"],
		]);
	});
	test("the embedded reason has its own sentence", () => {
		const [got] = notRun(
			["database.reachable"],
			"embedded_database_not_opened",
		);
		expect(got?.message).toContain("embedded");
	});
});
