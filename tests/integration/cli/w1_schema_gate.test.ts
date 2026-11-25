// Task 8 Part C (review I-3): with DATABASE_MIGRATE=off, openDatabase refuses a database
// whose schema is behind the code (every table and column of src/db/schema.ts must
// exist in schema public), instead of handing out a handle on which every call fails
// mid-flight. When migration runs, nothing changes.
//
// Task 3b Part A: the gate also compares enum labels (pg_catalog.pg_enum), so a database
// behind only by labels (migration 0004 renames one and adds one) is refused too.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	openDatabase,
	SchemaBehindError,
} from "../../../src/cli/open_database.js";
import {
	createDatabase,
	type Database,
	MIGRATIONS_FOLDER,
} from "../../../src/db/client.js";
import * as schema from "../../../src/db/schema.js";
import { missingSchemaColumns } from "../../../src/db/schema_check.js";
import { createMigratedMemoryDatabase } from "../../../src/db/template.js";
import { addedSince } from "../../support/schema_since.js";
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

/** Migrates the directory, then runs `statements` (parted by ";") on it, then closes it. */
async function migrateThen(statements?: string): Promise<void> {
	const handle = await openDatabase({ PGLITE_DATA_DIR: dataDir });
	try {
		for (const statement of statements?.split(";") ?? [])
			await handle.db.execute(sql.raw(statement));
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
		// Task 3b Part A: an entry is `table.column` or `enum <type>.<label>` (names only); the
		// brief leaves their order to the implementer, so either may fill the first ten.
		for (const name of missing)
			expect(name).toMatch(/^(?:enum )?[a-z_]+\.[a-z_0-9]+$/);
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
		// The real `pnpm retention:purge` (dry run), with only the variables it needs. The
		// process must exit by itself (runCli's kill is only a hang guard, reported as such).
		const r = runCli("src/cli/retention_purge.ts", {
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "off",
			SPOOL_DIR: join(dir, "spool"),
		});
		expect(r.signal, r.stderr).toBeNull();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(MESSAGE);
		expect(r.stderr.split("\n").filter((l) => /^\s+at /.test(l))).toEqual([]);
	});
});

const AT_0003 = "0003_identity_binding_and_read_back_spoken";

/**
 * Migrates the directory through `lastTag` and no further: the journal's migrations up to
 * that tag, applied by drizzle's own migrator exactly as src/db/client.ts `migrate` does
 * (same dialect call, same bookkeeping), so a later full migration applies the rest.
 * The catalog then is what a database really left at that migration holds.
 */
async function migrateThrough(lastTag: string): Promise<void> {
	const journal = JSON.parse(
		readFileSync(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"),
	) as { entries: { tag: string }[] };
	const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
	if (last < 0) throw new Error(`no migration tagged ${lastTag}`);
	const config = { migrationsFolder: MIGRATIONS_FOLDER };
	const migrations = readMigrationFiles(config);
	if (migrations.length !== journal.entries.length)
		throw new Error("journal and migration files disagree");
	const handle = await createDatabase({ dataDir });
	try {
		const internals = handle.db as unknown as {
			dialect: {
				migrate(m: unknown, session: unknown, c: unknown): Promise<void>;
			};
			session: unknown;
		};
		await internals.dialect.migrate(
			migrations.slice(0, last + 1),
			internals.session,
			config,
		);
	} finally {
		await handle.close();
	}
}

/** The labels of public.pending_action_status, in their order. */
async function pendingActionLabels(
	env: Record<string, string>,
): Promise<string[]> {
	const handle = await openDatabase(env);
	try {
		const result = await handle.db.execute(
			sql`select e.enumlabel as label from pg_catalog.pg_enum e
				join pg_catalog.pg_type t on t.oid = e.enumtypid
				join pg_catalog.pg_namespace n on n.oid = t.typnamespace
				where n.nspname = 'public' and t.typname = 'pending_action_status'
				order by e.enumsortorder`,
		);
		return result.rows.map((r) => String(r.label));
	} finally {
		await handle.close();
	}
}

describe("the schema gate compares enum labels (Task 3b Part A)", () => {
	test("a directory migrated only through 0003 with off rejects and names the missing labels", async () => {
		await migrateThrough(AT_0003);
		// Absent at 0003: exactly what the later migrations add, derived from their snapshots
		// (0004's labels `declined`, renamed from `cancelled`, and `failed`; 0006's column; and the
		// tables and columns of 0007 onwards).
		const since = addedSince(AT_0003);
		for (const name of [
			"contacts.phone_raw_verified_at",
			"enum pending_action_status.declined",
			"enum pending_action_status.failed",
			"appointments.visit_number",
		])
			expect(since, "precondition").toContain(name);
		const behind = await createDatabase({ dataDir });
		try {
			expect((await missingSchemaColumns(behind.db)).sort()).toEqual(since);
		} finally {
			await behind.close();
		}
		const outcome = await outcomeOf({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "off",
		});
		expect(outcome).toBeInstanceOf(SchemaBehindError);
		const error = outcome as SchemaBehindError;
		expect(error.message).toBe(MESSAGE);
		expect(error.missing).toEqual(since.slice(0, 10));
		expect(error.missing_total).toBe(since.length);
	});

	test("a migrated directory lacking exactly 0004's labels and 0006's column names those three", async () => {
		await migrateThen(
			`ALTER TABLE contacts DROP COLUMN phone_raw_verified_at;
			ALTER TYPE "public"."pending_action_status" RENAME VALUE 'declined' TO 'cancelled';
			ALTER TYPE "public"."pending_action_status" RENAME VALUE 'failed' TO 'w3b_not_failed'`,
		);
		const outcome = await outcomeOf({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "off",
		});
		expect(outcome).toBeInstanceOf(SchemaBehindError);
		expect((outcome as SchemaBehindError).missing).toEqual([
			"contacts.phone_raw_verified_at",
			"enum pending_action_status.declined",
			"enum pending_action_status.failed",
		]);
	});

	test("a migrated directory with one label renamed back rejects and names that label only", async () => {
		await migrateThen(
			`ALTER TYPE "public"."pending_action_status" RENAME VALUE 'declined' TO 'cancelled'`,
		);
		const outcome = await outcomeOf({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "off",
		});
		expect(outcome).toBeInstanceOf(SchemaBehindError);
		// `cancelled`, a label the code no longer declares, is not itself a mismatch.
		expect((outcome as SchemaBehindError).missing).toEqual([
			"enum pending_action_status.declined",
		]);
	});

	test("an extra label in the database that the code lacks resolves (a newer database is not behind)", async () => {
		await migrateThen(
			`ALTER TYPE "public"."pending_action_status" ADD VALUE 'w3b_extra_label'`,
		);
		expect(
			await outcomeOf({ PGLITE_DATA_DIR: dataDir, DATABASE_MIGRATE: "off" }),
		).toBe("resolved");
	});

	test("auto on the 0003 directory resolves (it migrates), and off then resolves too", async () => {
		await migrateThrough(AT_0003);
		const labels = await pendingActionLabels({
			PGLITE_DATA_DIR: dataDir,
			DATABASE_MIGRATE: "auto",
		});
		expect(labels).toContain("declined");
		expect(labels).toContain("failed");
		expect(labels).not.toContain("cancelled");
		expect(
			await outcomeOf({ PGLITE_DATA_DIR: dataDir, DATABASE_MIGRATE: "off" }),
		).toBe("resolved");
	});
});

/**
 * A migrated in-memory database whose enum-label read (any statement naming pg_enum or
 * enum_range) is tampered with: "throw" fails it; "null-label" returns the real rows with
 * the label `declined` (whatever column carries it, object or array rows) set to null.
 * Every other statement runs untouched. Drives missingSchemaColumns directly; src unchanged.
 */
async function tamperedEnumRead(
	mode: "throw" | "null-label",
): Promise<{ db: Database; close(): Promise<void> }> {
	const handle = await createMigratedMemoryDatabase();
	const client = (handle.db as unknown as { $client: PGlite }).$client;
	const nullDeclined = (value: unknown) =>
		value === "declined" ? null : value;
	class TamperedClient {
		async query(...args: Parameters<PGlite["query"]>) {
			const enumRead = /pg_enum|enum_range/i.test(String(args[0]));
			if (enumRead && mode === "throw")
				throw new Error("w3b: the enum catalog could not be read");
			const result = await client.query<unknown>(...args);
			if (!enumRead) return result;
			const rows = result.rows.map((row) =>
				Array.isArray(row)
					? row.map(nullDeclined)
					: Object.fromEntries(
							Object.entries(row as Record<string, unknown>).map(([k, v]) => [
								k,
								nullDeclined(v),
							]),
						),
			);
			return { ...result, rows };
		}
	}
	const db = drizzlePglite(new TamperedClient() as unknown as PGlite, {
		schema,
	}) as unknown as Database;
	return { db, close: () => handle.close() };
}

/** "rejected", or the list the check resolved with. */
async function checkOutcome(db: Database): Promise<"rejected" | string[]> {
	return missingSchemaColumns(db).then(
		(missing) => missing,
		() => "rejected" as const,
	);
}

describe("the enum-label read fails closed (Task 3b Part A, coordinator ruling)", () => {
	test("the enum-label query throwing makes the check reject, never resolve with []", async () => {
		const t = await tamperedEnumRead("throw");
		try {
			const outcome = await checkOutcome(t.db);
			// The error propagates (openDatabase then closes and rethrows) or becomes a
			// refusal (a non-empty list). An empty list would be a pass.
			expect(
				outcome === "rejected" || outcome.length > 0,
				`outcome: ${JSON.stringify(outcome)}`,
			).toBe(true);
			expect(outcome).not.toEqual([]);
		} finally {
			await t.close();
		}
	});

	test("a label row of unexpected shape (a null label) is a refusal or a missing entry, not a pass", async () => {
		const t = await tamperedEnumRead("null-label");
		try {
			const outcome = await checkOutcome(t.db);
			// The database is fully migrated; only the row carrying `declined` is malformed.
			expect(
				outcome === "rejected" ||
					outcome.includes("enum pending_action_status.declined"),
				`outcome: ${JSON.stringify(outcome)}`,
			).toBe(true);
		} finally {
			await t.close();
		}
	});
});
