import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	openDatabase,
	SchemaBehindError,
} from "../../../src/cli/open_database.js";
import { EnvError } from "../../../src/config/env.js";
import { createDatabase, type DatabaseHandle } from "../../../src/db/client.js";

// The environment is always an explicit object: never process.env, never a .env file.
// Each test gets a fresh PGlite directory, so "off" really starts from an empty database.
let dir: string;
let dataDir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nick-migrate-switch-"));
	dataDir = join(dir, "pglite");
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

async function publicTableCount(handle: DatabaseHandle): Promise<unknown> {
	try {
		const result = await handle.db.execute(
			sql`select count(*)::int as n from information_schema.tables where table_schema = 'public'`,
		);
		return result.rows[0]?.n;
	} finally {
		await handle.close();
	}
}

describe("openDatabase and DATABASE_MIGRATE", () => {
	// Task 8 Part C: an empty database with "off" is refused; it is still not migrated.
	test('DATABASE_MIGRATE "off" on an empty directory rejects with SchemaBehindError and leaves it un-migrated', async () => {
		await expect(
			openDatabase({ PGLITE_DATA_DIR: dataDir, DATABASE_MIGRATE: "off" }),
		).rejects.toBeInstanceOf(SchemaBehindError);
		// Probed without openDatabase: createDatabase neither migrates nor checks.
		expect(await publicTableCount(await createDatabase({ dataDir }))).toBe(0);
	});

	test("DATABASE_MIGRATE unset migrates", async () => {
		const handle = await openDatabase({ PGLITE_DATA_DIR: dataDir });
		expect(await publicTableCount(handle)).toBeGreaterThan(0);
	});

	test('DATABASE_MIGRATE "off" with { migrate: "always" } still migrates', async () => {
		const handle = await openDatabase(
			{ PGLITE_DATA_DIR: dataDir, DATABASE_MIGRATE: "off" },
			{ migrate: "always" },
		);
		expect(await publicTableCount(handle)).toBeGreaterThan(0);
	});

	test("an unknown DATABASE_MIGRATE value is an EnvError naming the variable, not the value", async () => {
		const outcome = await openDatabase({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "sometimes",
		}).then(
			async (handle) => {
				await handle.close();
				return "resolved";
			},
			(error: unknown) => error,
		);
		expect(outcome).toBeInstanceOf(EnvError);
		const problems = (outcome as EnvError).problems;
		expect(problems.some((p) => p.includes("DATABASE_MIGRATE"))).toBe(true);
		expect(problems.join("\n")).not.toContain("sometimes");
	});
});

describe("runMigrateCli", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test('migrates even with DATABASE_MIGRATE "off" and prints the driver', async () => {
		// Imported here, not at the top: until runMigrateCli exists, migrate_cli.ts runs as a
		// script on import, with process.env. The stubs keep that run off any real database
		// and inside this test's temp directory.
		vi.stubEnv("DATABASE_URL", undefined);
		vi.stubEnv("PGLITE_DATA_DIR", join(dir, "import-side-effect"));
		const { runMigrateCli } = await import("../../../src/db/migrate_cli.js");
		const out: string[] = [];
		const env = { PGLITE_DATA_DIR: dataDir, DATABASE_MIGRATE: "off" };
		expect(
			await runMigrateCli(env, {
				stdout: (text: string) => {
					out.push(text);
				},
			}),
		).toBe(0);
		expect(out.join("")).toMatch(/^migrations applied \(pglite\)\n?$/);
		// Probed with "off", so the probe itself migrates nothing.
		expect(await publicTableCount(await openDatabase(env))).toBeGreaterThan(0);
	});

	// Amendment 2 (B7, review Minor 2).
	test("refuses an unknown DATABASE_MIGRATE value with exit 1 and migrates nothing", async () => {
		vi.stubEnv("DATABASE_URL", undefined);
		vi.stubEnv("PGLITE_DATA_DIR", join(dir, "import-side-effect"));
		const { runMigrateCli } = await import("../../../src/db/migrate_cli.js");
		const out: string[] = [];
		expect(
			await runMigrateCli(
				{ PGLITE_DATA_DIR: dataDir, DATABASE_MIGRATE: "sometimes" },
				{
					stdout: (text: string) => {
						out.push(text);
					},
				},
			),
		).toBe(1);
		expect(out.join("")).not.toContain("migrations applied");
		// Task 8 Part C: probed without openDatabase, whose "off" now refuses an empty database.
		const probe = await createDatabase({ dataDir });
		expect(await publicTableCount(probe)).toBe(0);
	});
});
