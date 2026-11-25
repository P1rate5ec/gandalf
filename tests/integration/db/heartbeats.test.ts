// F-02, Task 1: the table that says when the clock last ran and what the delivery worker says of
// itself. Two rows, codes and states only; the row rule itself is proved on a real server in
// tests/postgres/heartbeats_role.pgtest.ts.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { type Database, MIGRATIONS_FOLDER } from "../../../src/db/client.js";
import {
	BEAT_ERROR_KINDS,
	HEARTBEAT_NAMES,
	WORKER_STATES,
} from "../../../src/db/schema_heartbeats.js";
import {
	NOT_PERSONAL_COLUMNS,
	PERSONAL_DATA_COLUMNS,
} from "../../../src/services/retention_coverage.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

let t: TestDatabase;
let db: Database;
beforeEach(async () => {
	t = await createTestDatabase();
	db = t.db;
});
afterEach(async () => {
	await t?.close();
});

const put = (name: string, state: string | null, kind: string | null = null) =>
	db.execute(
		sql`insert into process_heartbeats (name, state, last_error_kind, updated_at) values (${name}, ${state}, ${kind}, now())`,
	);
const count = async () =>
	(await db.execute(sql`select count(*)::int as n from process_heartbeats`))
		.rows[0]?.n;

test("the vocabularies are the design's", () => {
	expect([...HEARTBEAT_NAMES]).toEqual(["follow_up_clock", "delivery_worker"]);
	expect([...BEAT_ERROR_KINDS]).toEqual([
		"switches_unreadable",
		"database",
		"unexpected",
		"provider_refused",
	]);
	expect([...WORKER_STATES]).toEqual(["on", "off"]);
});

// On an empty table, so that no refusal is a key clash. Catches a check that is missing, or one
// that lets NULL through (`state in (...)` alone is NULL, so not false, for a worker with no state),
// and a kind column that would hold a message, a host or a number.
test.each([
	["brain", null, null],
	["", null, null],
	["follow_up_clock", "on", null],
	["follow_up_clock", "off", null],
	["delivery_worker", null, null],
	["delivery_worker", "maybe", null],
	["delivery_worker", "ON", null],
	["follow_up_clock", null, "+14165550123"],
	["follow_up_clock", null, ""],
	["delivery_worker", "on", "connect ECONNREFUSED 10.0.0.1:5432"],
] as const)(
	"refused: name %j, state %j, kind %j",
	async (name, state, kind) => {
		expect(await count()).toBe(0); // the table is there: the refusal is a check
		await expect(put(name, state, kind)).rejects.toThrow();
		expect(await count()).toBe(0);
	},
);

test("the two names, every kind and the worker's two states fit; one row each", async () => {
	for (const kind of [null, ...BEAT_ERROR_KINDS]) {
		await db.execute(sql`delete from process_heartbeats`);
		await put("follow_up_clock", null, kind);
		await put("delivery_worker", "off", kind);
	}
	expect(await count()).toBe(2);
	await expect(put("delivery_worker", "on")).rejects.toThrow();
	await expect(
		db.execute(
			sql`update process_heartbeats set updated_at = null where name = 'follow_up_clock'`,
		),
	).rejects.toThrow();
});

test("row security is on, with three policies and no delete policy", async () => {
	const [row] = (
		await db.execute(
			sql`select relrowsecurity as on from pg_class where relname = 'process_heartbeats'`,
		)
	).rows;
	expect(row?.on).toBe(true);
	const p = await db.execute(
		sql`select policyname, cmd, qual, with_check, permissive, roles::text as roles from pg_policies where tablename = 'process_heartbeats' order by policyname`,
	);
	expect(p.rows.map((r) => [r.policyname, r.cmd])).toEqual([
		["heartbeats_insert", "INSERT"],
		["heartbeats_read", "SELECT"],
		["heartbeats_update", "UPDATE"],
	]);
	// Each names the pivot table by its schema (a decoy first on a search_path is another table).
	for (const r of p.rows.filter((one) => one.cmd !== "SELECT"))
		for (const word of [
			"has_table_privilege",
			"public.follow_up_switches",
			"UPDATE",
			"delivery_worker",
		])
			expect(String(r.with_check)).toContain(word);
	// Without USING the clock's row could be taken over by renaming it.
	expect(String(p.rows[2]?.qual)).toContain("has_table_privilege");
	// For every role: a policy that named one would lock the other out (or leave it open).
	for (const r of p.rows) expect(r.roles).toBe("{public}");
});

// Catches a hand-written migration, or one that changes another table with it.
test("migration 0018 is journaled, has its snapshot and touches this table only", () => {
	const meta = (file: string) =>
		readFileSync(join(MIGRATIONS_FOLDER, "meta", file), "utf8");
	const entry = (
		JSON.parse(meta("_journal.json")) as {
			entries: { idx: number; tag: string }[];
		}
	).entries.find((e) => e.idx === 18);
	expect(entry?.tag).toBe("0018_process_heartbeats");
	expect(
		readdirSync(MIGRATIONS_FOLDER).filter((f) => f.startsWith("0018")),
	).toEqual(["0018_process_heartbeats.sql"]);
	const snapshot = JSON.parse(meta("0018_snapshot.json")) as {
		tables: Record<
			string,
			{ isRLSEnabled: boolean; policies: Record<string, unknown> }
		>;
	};
	const table = snapshot.tables["public.process_heartbeats"];
	expect(Object.keys(table?.policies ?? {}).sort()).toEqual([
		"heartbeats_insert",
		"heartbeats_read",
		"heartbeats_update",
	]);
	const text = readFileSync(
		join(MIGRATIONS_FOLDER, "0018_process_heartbeats.sql"),
		"utf8",
	);
	expect(text.match(/CREATE TABLE/g)).toHaveLength(1);
	expect(text.match(/ENABLE ROW LEVEL SECURITY/g)).toHaveLength(1);
	expect(text.match(/CREATE POLICY/g)).toHaveLength(3);
	expect(text).not.toMatch(/\b(DROP|GRANT|REVOKE|DELETE FROM|INSERT INTO)\b/);
	for (const [, altered] of text.matchAll(/ALTER TABLE "([a-z_]+)"/g))
		expect(altered).toBe("process_heartbeats");
});

test("its text columns are kept: states and codes, nothing personal", () => {
	for (const column of ["name", "last_error_kind", "state"])
		expect(NOT_PERSONAL_COLUMNS).toContain(`process_heartbeats.${column}`);
	expect(PERSONAL_DATA_COLUMNS.join()).not.toContain("process_heartbeats");
});
