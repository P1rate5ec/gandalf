// pnpm doctor: its database reads (src/services/doctor/db_reads.ts). Every read runs in a
// READ ONLY transaction, so the server itself refuses a write; the reads reuse the readiness
// probe, the schema gate and the runtime-role checker. PGlite proves the logic only: nothing
// here ran against a PostgreSQL server.
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SystemClock } from "../../../src/adapters/clock/system.js";
import { applyRuntimeGrants } from "../../../src/db/runtime_role.js";
import { sqlState } from "../../../src/services/deps.js";
import {
	decideClock,
	decideRole,
} from "../../../src/services/doctor/checks_database.js";
import {
	probeDatabase,
	readClockFacts,
	readMissingSchema,
	readOnly,
	readRoleFacts,
} from "../../../src/services/doctor/db_reads.js";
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
			if (!got.ok) {
				expect(got.code).toBe("database_unavailable");
				expect(got.error_class).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
			}
		} finally {
			await failing.close();
		}
	});
});

describe("readMissingSchema", () => {
	test("nothing missing on a migrated database", async () => {
		expect(await readMissingSchema(t.db)).toEqual([]);
	});
	test("names a dropped column", async () => {
		await t.db.execute(sql`alter table calls drop column summary`);
		expect(await readMissingSchema(t.db)).toEqual(["calls.summary"]);
	});
});

describe("readRoleFacts", () => {
	test("the embedded session owns the tables; the checker is not asked", async () => {
		const facts = await readRoleFacts(t.db);
		expect(facts).toEqual({
			current_user: "postgres",
			table_owners: ["postgres"],
		});
		expect(decideRole("postgres", facts).code).toBe("session_is_owner_role");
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
			expect(outcome).toEqual({ ok: true, statements: 7 });
		});
		afterEach(async () => {
			await raw(t).query("reset role");
		});

		test("the checker is asked through the read-only transaction and finds no problem", async () => {
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			expect(facts).toEqual({
				current_user: "doc_rt",
				table_owners: ["postgres"],
				problems: [],
			});
			expect(decideRole("postgres", facts).status).toBe("pass");
		});

		test("a privilege that weakens the audit trail is named", async () => {
			await raw(t).query("grant delete on calls to doc_rt");
			await raw(t).query("set role doc_rt");
			const facts = await readRoleFacts(t.db);
			expect(facts.problems).toEqual(["excess_table_privileges"]);
			expect(decideRole("postgres", facts).status).toBe("fail");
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
});
