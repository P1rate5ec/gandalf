// HR-2 (Low): the start-up refusal for a database behind the code names what is missing. With
// DATABASE_MIGRATE=off, the one line a command prints (a real entry point, `pnpm retention:purge`)
// still says to run `pnpm db:migrate` as the owner role, and names the missing tables/columns and
// enum labels: identifiers from the code's own expected list (never a value read from the
// database). The coordinator's ruling (2026-11-17): SchemaBehindError keeps its fixed `message`
// and its `missing` list capped at 10; it carries the total as a new numeric field
// `missing_total`; the PRINTED line adds the names of `missing`, sorted, then "and N more" with
// N = missing_total minus the names printed. Nothing else about the database (here the PGlite
// directory) is printed. Today the line names nothing (the list is held and never printed).
// The PostgreSQL form (no connection string, user, host, port or database name printed) is in
// tests/postgres/w2_hr2_schema_refusal.pgtest.ts.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	openDatabase,
	SchemaBehindError,
} from "../../../src/cli/open_database.js";
import { createDatabase, MIGRATIONS_FOLDER } from "../../../src/db/client.js";
import { missingSchemaColumns } from "../../../src/db/schema_check.js";
import { addedSince } from "../../support/schema_since.js";
import { runCli } from "./run_cli.js";

const ADVICE = "run pnpm db:migrate as the owner role";
const MESSAGE =
	"database schema is behind the code; run pnpm db:migrate as the owner role";
const AT_0005 = "0005_call_cap_index_and_always_triggers";
const MAX_NAMES = 10;
/** A schema identifier as the check names it: `table.column` or `enum <type>.<label>`. */
const NAME = /(?:enum )?[a-z_][a-z_0-9]*\.[a-z_0-9]+/g;

let dir: string;
let dataDir: string;
beforeEach(() => {
	// Distinctive names, so a line that echoed the environment or the directory would show it.
	dir = mkdtempSync(join(tmpdir(), "nick-hr2-qv8"));
	dataDir = join(dir, "pglite-marker-w4m2");
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

/** Migrates the directory through `lastTag` and no further, as drizzle's migrator does. */
async function migrateThrough(lastTag: string): Promise<void> {
	const journal = JSON.parse(
		readFileSync(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"),
	) as { entries: { tag: string }[] };
	const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
	if (last < 0) throw new Error(`no migration tagged ${lastTag}`);
	const config = { migrationsFolder: MIGRATIONS_FOLDER };
	const migrations = readMigrationFiles(config);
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

/** Migrates the directory fully, then runs `statements` on it (a database behind by those only). */
async function migrateThen(...statements: string[]): Promise<void> {
	const handle = await openDatabase({ PGLITE_DATA_DIR: dataDir });
	try {
		for (const statement of statements)
			await handle.db.execute(sql.raw(statement));
	} finally {
		await handle.close();
	}
}
const DROP_COLUMN = "ALTER TABLE contacts DROP COLUMN phone_raw_verified_at";

/** Everything the code expects and the directory lacks (the check's own full list). */
async function fullMissingList(): Promise<string[]> {
	const handle = await createDatabase({ dataDir });
	try {
		return await missingSchemaColumns(handle.db);
	} finally {
		await handle.close();
	}
}

/** The real command, migrations off: exit 1 and its stderr lines (the run must end by itself). */
function refusal(): string[] {
	const r = runCli("src/cli/retention_purge.ts", {
		PGLITE_DATA_DIR: dataDir,
		DATABASE_MIGRATE: "off",
		SPOOL_DIR: join(dir, "spool"),
	});
	expect(r.signal, r.stderr).toBeNull();
	expect(r.status, r.stderr).toBe(1);
	expect(r.stdout, "nothing on stdout").toBe("");
	return r.stderr.split("\n").filter((line) => line !== "");
}

/** The refusal openDatabase raises on the directory with migrations off (the handle is closed). */
async function refusedWith(): Promise<SchemaBehindError> {
	const outcome = await openDatabase({
		PGLITE_DATA_DIR: dataDir,
		DATABASE_MIGRATE: "off",
	}).then(
		async (handle) => {
			await handle.close();
			return "resolved";
		},
		(error: unknown) => error,
	);
	expect(outcome).toBeInstanceOf(SchemaBehindError);
	return outcome as SchemaBehindError;
}

/** The names on the line, in the order printed, and the "and N more" count (0 when absent). */
function namesOn(line: string): { names: string[]; more: number } {
	const more = /\band (\d+) more\b/.exec(line);
	return {
		names: line.match(NAME) ?? [],
		more: more === null ? 0 : Number(more[1]),
	};
}

function expectNothingOfTheDirectory(lines: string[]): void {
	const text = lines.join("\n");
	for (const value of [dataDir, dir, "pglite-marker-w4m2", "qv8"])
		expect(text, "nothing about the database's location").not.toContain(value);
}

describe("HR-2: the refusal names what is missing", () => {
	test("HR-2a a database lacking only contacts.phone_raw_verified_at: the one printed line names it and still says to run pnpm db:migrate as the owner role", async () => {
		await migrateThen(DROP_COLUMN);
		expect(await fullMissingList(), "precondition").toEqual([
			"contacts.phone_raw_verified_at",
		]);
		const lines = refusal();
		expect(lines, "one line").toHaveLength(1);
		const [line = ""] = lines;
		expect(line).toContain(ADVICE);
		expect(line).toContain("contacts.phone_raw_verified_at");
		expect(namesOn(line)).toEqual({
			names: ["contacts.phone_raw_verified_at"],
			more: 0,
		});
		expectNothingOfTheDirectory(lines);
	});

	test("HR-2f a database really left at migration 0005: the line names the first ten of exactly what the later migrations add, and counts the rest", async () => {
		await migrateThrough(AT_0005);
		const since = addedSince(AT_0005);
		for (const name of [
			"contacts.phone_raw_verified_at",
			"appointments.visit_number",
		])
			expect(since, "precondition").toContain(name);
		expect((await fullMissingList()).sort()).toEqual(since);
		const lines = refusal();
		expect(lines, "one line").toHaveLength(1);
		const [line = ""] = lines;
		expect(line).toContain(ADVICE);
		expect(namesOn(line)).toEqual({
			names: since.slice(0, MAX_NAMES),
			more: since.length - MAX_NAMES,
		});
		expectNothingOfTheDirectory(lines);
	});

	test("HR-2b an empty database (every name missing): the line lists the error's names (at most 10), sorted, then 'and N more' for the rest of the total", async () => {
		const full = await fullMissingList();
		expect(full.length, "precondition: more than 10 missing").toBeGreaterThan(
			MAX_NAMES,
		);
		const error = await refusedWith();
		const lines = refusal();
		expect(lines, "one line").toHaveLength(1);
		const [line = ""] = lines;
		expect(line).toContain(ADVICE);
		const { names, more } = namesOn(line);
		expect(names.length, "at least one name").toBeGreaterThan(0);
		expect(names.length, "bounded").toBeLessThanOrEqual(MAX_NAMES);
		expect(names, "the error's names, sorted").toEqual(
			[...error.missing].sort(),
		);
		for (const name of names)
			expect(full, "a name the check reports").toContain(name);
		expect(more, "'and N more' counts the rest").toBe(
			full.length - names.length,
		);
		expectNothingOfTheDirectory(lines);
	});

	test("HR-2e the error keeps its fixed message and its cap of 10 names, and carries the total as missing_total", async () => {
		const full = await fullMissingList();
		const error = await refusedWith();
		expect(error.message).toBe(MESSAGE);
		expect(error.missing.length).toBeLessThanOrEqual(MAX_NAMES);
		expect(error.missing.length).toBeGreaterThan(0);
		expect(
			(error as SchemaBehindError & { missing_total?: unknown }).missing_total,
			"missing_total",
		).toBe(full.length);
	});

	test("HR-2c a few names missing (one column and one enum label): all are listed, sorted, with no 'and N more'", async () => {
		await migrateThen(
			DROP_COLUMN,
			`ALTER TYPE "public"."pending_action_status" RENAME VALUE 'declined' TO 'cancelled'`,
		);
		const full = [...(await fullMissingList())].sort();
		expect(full, "precondition").toEqual([
			"contacts.phone_raw_verified_at",
			"enum pending_action_status.declined",
		]);
		const [line = ""] = refusal();
		expect(namesOn(line)).toEqual({ names: full, more: 0 });
	});
});
