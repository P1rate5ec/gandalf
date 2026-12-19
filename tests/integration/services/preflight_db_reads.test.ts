// pnpm preflight: its database reads (src/services/preflight/db_reads.ts). Every read runs in a
// READ ONLY transaction, so the server itself refuses a write; the reads reuse the readiness
// probe, the schema gate and the runtime-role checker. PGlite proves the logic only: nothing
// here ran against a PostgreSQL server.
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SystemClock } from "../../../src/adapters/clock/system.js";
import {
	applyRuntimeGrants,
	NO_ACCESS_TABLES,
	noAccessTables,
	OWNER_ONLY_TABLES,
} from "../../../src/db/runtime_role.js";
import { sqlState } from "../../../src/services/deps.js";
import {
	decideClock,
	decideReachable,
	decideRole,
	decideSchema,
} from "../../../src/services/preflight/checks_database.js";
import {
	failureFacts,
	probeDatabase,
	readClockFacts,
	readOnly,
	readRoleFacts,
	readSchemaFacts,
} from "../../../src/services/preflight/db_reads.js";
import { declaredTables } from "../../../src/services/preflight/grant_reads.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";

let t: TestDatabase;
beforeEach(async () => {
	t = await createTestDatabase();
});
afterEach(async () => {
	await t.close();
});

const raw = (database: TestDatabase): PGlite =>
	(database.db as unknown as { $client: PGlite }).$client;

/** `table.column` of every identity column the migrated database itself has, sorted. */
async function identityColumns(): Promise<string[]> {
	const result = await t.db.execute(
		sql`select table_name || '.' || column_name as name from information_schema.columns
			where table_schema = 'public' and is_identity = 'YES'`,
	);
	const names = result.rows.map((r) => String(r.name)).sort();
	// The two the schema has had from the start: an empty or partial read proves nothing.
	for (const name of ["audit_events.id", "negotiation_events.id"])
		expect(names, "precondition").toContain(name);
	return names;
}

describe("readOnly", () => {
	test("the server refuses a write inside it (SQLSTATE 25006), and nothing is stored", async () => {
		const write = readOnly(t.db, (tx) =>
			tx.execute(
				sql`insert into tasks (kind, title, status) values ('callback', 'x', 'open')`,
			),
		);
		const error = await write.then(
			() => undefined,
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(Error);
		expect(sqlState(error)).toBe("25006");
		const count = await t.db.execute(sql`select count(*)::int as n from tasks`);
		expect(count.rows[0]?.n).toBe(0);
	});
});

describe("probeDatabase", () => {
	test("ok on a database that answers", async () => {
		expect(await probeDatabase(t.db)).toEqual({ ok: true });
	});
	test("not ok, with a class and no message, on a database that is down", async () => {
		const failing = await createFailingTestDatabase();
		try {
			failing.goDown();
			const got = await probeDatabase(failing.db);
			expect(got.ok).toBe(false);
			if (!got.ok)
				expect(got.error).toMatch(
					/^[A-Za-z][A-Za-z0-9_]*( \([A-Za-z0-9_]+\))?$/,
				);
			expect(decideReachable(got).code).toBe("database_unavailable");
		} finally {
			await failing.close();
		}
	});
});

describe("failureFacts", () => {
	const pgError = (code: string) =>
		Object.assign(new Error("secret host db.internal"), { code });
	test("the class, the plain code and the SQLSTATE; never the message (DR2-8)", () => {
		const facts = failureFacts(pgError("3D000"));
		expect(facts).toEqual({
			ok: false,
			error: "Error (3D000)",
			sqlstate: "3D000",
		});
		expect(decideReachable(facts).code).toBe("database_refused_connection");
	});
	test("a SQLSTATE in the cause chain is found", () => {
		const outer = new Error("wrapped", { cause: pgError("28P01") });
		expect(decideReachable(failureFacts(outer)).code).toBe(
			"database_refused_connection",
		);
	});
	test("a failure without a SQLSTATE is the server not answering", () => {
		const facts = failureFacts(new TypeError("x"));
		expect(facts).toEqual({ ok: false, error: "TypeError" });
		expect(decideReachable(facts).code).toBe("database_unavailable");
	});
});

describe("readSchemaFacts", () => {
	test("nothing missing on a migrated database", async () => {
		const facts = await readSchemaFacts(t.db);
		expect(facts.missing).toEqual([]);
		expect(facts.public_tables).toBeGreaterThan(5);
		expect(facts.visible_columns).toBeGreaterThan(facts.public_tables);
	});
	test("names a dropped column", async () => {
		await t.db.execute(sql`alter table calls drop column summary`);
		const facts = await readSchemaFacts(t.db);
		expect(facts.missing).toEqual(["calls.summary"]);
		expect(decideSchema(facts, 10).code).toBe("schema_behind");
	});
});

describe("readRoleFacts", () => {
	test("the embedded session owns the tables; the checker is not asked", async () => {
		const facts = await readRoleFacts(t.db);
		expect(facts).toMatchObject({
			current_user: "postgres",
			is_superuser: true,
			table_owners: ["postgres"],
			grants_missing: [],
		});
		expect(facts.problems).toBeUndefined();
		expect(decideRole("postgres", facts, "default").code).toBe(
			"session_is_owner_role",
		);
	});

	describe("as a granted runtime role (SET ROLE on the one PGlite session)", () => {
		const roles = { runtime_role: "doc_rt", owner_role: "postgres" };
		beforeEach(async () => {
			const pg = raw(t);
			await pg.query("create role doc_rt nologin");
			const outcome = await applyRuntimeGrants(
				{
					query: async (text, values) => ({
						rows: (await pg.query<Record<string, unknown>>(text, values ?? []))
							.rows,
					}),
				},
				roles,
			);
			expect(outcome).toEqual({ ok: true, statements: 10 });
		});
		afterEach(async () => {
			await raw(t).query("reset role");
		});

		test("the checker is asked through the read-only transaction and finds no problem", async () => {
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			expect(facts).toMatchObject({
				current_user: "doc_rt",
				is_superuser: false,
				table_owners: ["postgres"],
				grants_missing: [],
				problems: [],
			});
			expect(facts.grants_held).toBeGreaterThan(20);
			expect(decideRole("postgres", facts, "default").status).toBe("pass");
		});

		test("a grant the brain needs that was taken away is named: table and privilege (DR2-3)", async () => {
			await raw(t).query("revoke insert, update on calls from doc_rt");
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			expect(facts.grants_missing).toEqual(["calls.INSERT", "calls.UPDATE"]);
			const line = decideRole("postgres", facts, "default");
			expect(line.status).toBe("fail");
			expect(line.code).toBe("runtime_role_missing_privileges");
		});

		test("a table the code does not declare is not asked about and never named (DR2-15)", async () => {
			await raw(t).query('create table public."zz_not_declared" (id int)');
			await raw(t).query('revoke all on public."zz_not_declared" from doc_rt');
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			expect(facts.grants_missing).toEqual([]);
			expect(JSON.stringify(facts)).not.toContain("zz_not_declared");
			expect(decideRole("postgres", facts, "default").status).toBe("pass");
		});

		test("the tables asked about are exactly the ones src/db/schema.ts declares", async () => {
			const declared = declaredTables().map((table) => table.name);
			expect(declared).toContain("calls");
			expect(declared).toContain("audit_events");
			expect(declared.length).toBeGreaterThan(10);
			// The sequences checked are exactly the identity columns the database has.
			expect(
				declaredTables()
					.flatMap((table) =>
						table.sequence_columns.map((column) => `${table.name}.${column}`),
					)
					.sort(),
			).toEqual(await identityColumns());
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			// SELECT, INSERT, UPDATE on each, less UPDATE on the two append-only tables, less
			// INSERT and UPDATE on the owner-only ones, and less the SELECT the phone tables (statement
			// 9, review M1) and the owner records (statement 9 of the public kind, review F-2, D-161)
			// no longer give; none of it is missing either.
			const owners = OWNER_ONLY_TABLES;
			expect(facts.grants_held).toBe(
				declared.length * 3 -
					2 -
					owners.length * 2 -
					noAccessTables("public").length,
			);
			// Two phone tables (0019), three push tables (0024, D-158), the phone's replay keys (0029,
			// D-168); seven owner records (D-161), three of D-167 (reviews), the job notes (D-168),
			// a job's checklist, its templates and the time worked (D-185, D-186).
			expect(NO_ACCESS_TABLES.length).toBe(6);
			expect(noAccessTables("public").length).toBe(20);
			expect(facts.grants_missing).toEqual([]);
		});

		test("sequence privileges taken away are named as table.column.PRIVILEGE (DR2-16)", async () => {
			const columns = await identityColumns();
			await raw(t).query(
				"revoke all on all sequences in schema public from doc_rt",
			);
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			expect(facts.grants_missing).toEqual(
				columns.flatMap((name) => [`${name}.SELECT`, `${name}.USAGE`]),
			);
			expect(decideRole("postgres", facts, "default").code).toBe(
				"runtime_role_missing_privileges",
			);
		});

		test("UPDATE on the append-only tables is not a grant the role should hold", async () => {
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			expect(facts.grants_missing).not.toContain("audit_events.UPDATE");
			expect(facts.grants_missing).not.toContain("negotiation_events.UPDATE");
		});

		test("a privilege that weakens the audit trail is named", async () => {
			await raw(t).query("grant delete on calls to doc_rt");
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			expect(facts.problems).toEqual(["excess_table_privileges"]);
			expect(decideRole("postgres", facts, "default").status).toBe("fail");
		});
	});
});

describe("readClockFacts", () => {
	test("the real clocks agree and an empty calls table has no newest call", async () => {
		const facts = await readClockFacts(t.db, new SystemClock());
		expect(facts.newest_call_ms).toBeNull();
		expect(decideClock(facts).status).toBe("pass");
	});

	test("a process clock an hour off is seen", async () => {
		const clock = new ManualClock(new Date(Date.now() - 3_600_000));
		const got = decideClock(await readClockFacts(t.db, clock));
		expect(got.status).toBe("warn");
		expect(got.code).toBe("database_clock_differs");
	});

	test("the newest stored call is read as UTC milliseconds; one in the future fails", async () => {
		await t.db.execute(
			sql`insert into calls (direction, provider, provider_call_id, started_at) values
				('inbound', 'test', 'old', '2026-01-01T00:00:00Z'),
				('inbound', 'test', 'future', '2099-01-01T00:00:00Z')`,
		);
		const facts = await readClockFacts(t.db, new SystemClock());
		expect(facts.newest_call_ms).toBe(Date.parse("2099-01-01T00:00:00Z"));
		expect(decideClock(facts).code).toBe("stored_call_in_future");
	});

	test("a simulated call is not the newest call: the caps do not count it (DR2-5)", async () => {
		await t.db.execute(
			sql`insert into calls (direction, provider, provider_call_id, started_at, is_simulated) values
				('inbound', 'test', 'real', '2026-01-01T00:00:00Z', false),
				('inbound', 'test', 'sim', '2099-01-01T00:00:00Z', true)`,
		);
		const facts = await readClockFacts(t.db, new SystemClock());
		expect(facts.newest_call_ms).toBe(Date.parse("2026-01-01T00:00:00Z"));
		expect(decideClock(facts).status).toBe("pass");
	});
});
