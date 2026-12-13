// Re-review R5 (2026-12-13): a start gate that notices a migration the database has not had, even
// one that changes only a constraint (0020), and fails closed when it cannot tell.
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	journalMigrations,
	migrationProblems,
	missingMigrations,
} from "../../../src/db/migration_check.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

test("the journal lists every migration by tag, in order, each with its time", () => {
	const all = journalMigrations();
	expect(all.length).toBeGreaterThanOrEqual(20);
	expect(all[0]?.tag).toBe("0000_init");
	expect(all.map((m) => m.tag)).toContain("0020_owner_phone_task_source");
	for (const m of all) expect(Number.isSafeInteger(m.when)).toBe(true);
});

test("a fully migrated database misses nothing, and the gate says nothing", async () => {
	expect(await missingMigrations(deps.db)).toEqual({ ok: true, missing: [] });
	expect(await migrationProblems(deps.db)).toEqual([]);
});

test("a database without the last migration is named by its tag, with the command that fixes it", async () => {
	const last = journalMigrations().at(-1);
	if (last === undefined) throw new Error("no migrations");
	await deps.db.execute(
		sql`delete from drizzle.__drizzle_migrations where created_at = ${last.when}`,
	);
	expect(await missingMigrations(deps.db)).toEqual({
		ok: true,
		missing: [last.tag],
	});
	const problems = await migrationProblems(deps.db);
	expect(problems).toHaveLength(1);
	expect(problems[0]).toContain(last.tag);
	expect(problems[0]).toContain("pnpm db:migrate");
});

test("a list of applied migrations that cannot be read refuses, in plain words", async () => {
	await deps.db.execute(sql`drop table drizzle.__drizzle_migrations`);
	expect(await missingMigrations(deps.db)).toEqual({ ok: false });
	const problems = await migrationProblems(deps.db);
	expect(problems).toEqual([
		"the database's list of applied migrations could not be read; run pnpm db:migrate as the owner role, then start again",
	]);
});
