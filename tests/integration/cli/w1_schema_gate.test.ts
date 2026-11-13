// Task 8 Part C (review I-3): with DATABASE_MIGRATE=off, openDatabase refuses a database
// whose schema is behind the code (every table and column of src/db/schema.ts must
// exist in schema public), instead of handing out a handle on which every call fails
// mid-flight. When migration runs, nothing changes.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	openDatabase,
	SchemaBehindError,
} from "../../../src/cli/open_database.js";
import { runCli } from "./run_cli.js";

const MESSAGE =
	"database schema is behind the code; run pnpm db:migrate as the owner role";

// The environment is always an explicit object: never process.env, never a .env file.
let dir: string;
let dataDir: string;
beforeEach(() => {
	// A distinctive directory name, so a message that echoed the environment would show it.
	dir = mkdtempSync(join(tmpdir(), "nick-schema-gate-zq7"));
	dataDir = join(dir, "pglite-marker-k3x9");
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

/** The outcome of openDatabase: "resolved" (the handle is closed again) or the rejection. */
async function outcomeOf(
	env: Record<string, string | undefined>,
): Promise<unknown> {
	return openDatabase(env).then(
		async (handle) => {
			await handle.close();
			return "resolved";
		},
		(error: unknown) => error,
	);
}

/** Migrates the directory, then runs `statement` on it, then closes it. */
async function migrateThen(statement?: string): Promise<void> {
	const handle = await openDatabase({ PGLITE_DATA_DIR: dataDir });
	try {
		if (statement !== undefined) await handle.db.execute(sql.raw(statement));
	} finally {
		await handle.close();
	}
}

describe("openDatabase refuses a schema behind the code when DATABASE_MIGRATE=off (Task 8 Part C)", () => {
	test("an empty directory with off rejects with SchemaBehindError", async () => {
		const outcome = await outcomeOf({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "off",
		});
		expect(outcome).toBeInstanceOf(SchemaBehindError);
		expect((outcome as SchemaBehindError).message).toBe(MESSAGE);
		const missing = (outcome as SchemaBehindError).missing;
		expect(missing.length).toBeGreaterThan(0);
		expect(missing.length).toBeLessThanOrEqual(10);
		for (const name of missing) expect(name).toMatch(/^[a-z_]+\.[a-z_0-9]+$/);
	});

	test("a migrated directory with off resolves", async () => {
		await migrateThen();
		expect(
			await outcomeOf({ PGLITE_DATA_DIR: dataDir, DATABASE_MIGRATE: "off" }),
		).toBe("resolved");
	});

	test("a migrated directory missing one column rejects and names it", async () => {
		await migrateThen("ALTER TABLE calls DROP COLUMN summary");
		const outcome = await outcomeOf({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "off",
		});
		expect(outcome).toBeInstanceOf(SchemaBehindError);
		expect((outcome as SchemaBehindError).missing).toContain("calls.summary");
	});

	test("auto on an empty directory resolves (it migrates)", async () => {
		const handle = await openDatabase({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "auto",
		});
		try {
			const result = await handle.db.execute(
				sql`select count(*)::int as n from information_schema.columns where table_schema = 'public' and table_name = 'calls' and column_name = 'summary'`,
			);
			expect(result.rows[0]?.n).toBe(1);
		} finally {
			await handle.close();
		}
	});

	test("the error carries no value from the environment", async () => {
		const outcome = await outcomeOf({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "off",
		});
		expect(outcome).toBeInstanceOf(SchemaBehindError);
		const error = outcome as SchemaBehindError;
		const text = [
			error.message,
			String(error),
			error.stack ?? "",
			JSON.stringify(error.missing),
		].join("\n");
		for (const value of [dataDir, dir, "pglite-marker-k3x9", "zq7"])
			expect(text).not.toContain(value);
	});

	test("a command entry point prints the one line and exits 1, with no stack trace", () => {
		// The real `pnpm retention:purge` (dry run), with only the variables it needs.
		const started = Date.now();
		const r = runCli("src/cli/retention_purge.ts", {
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "off",
			SPOOL_DIR: join(dir, "spool"),
		});
		expect(Date.now() - started).toBeLessThan(20_000);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(MESSAGE);
		expect(r.stderr.split("\n").filter((l) => /^\s+at /.test(l))).toEqual([]);
	});
});
