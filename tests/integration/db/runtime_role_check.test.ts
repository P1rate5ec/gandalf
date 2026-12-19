import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	APPEND_ONLY_TABLES,
	applyRuntimeGrants,
	checkRuntimeRole,
	NO_ACCESS_TABLES,
	noAccessTables,
	OFFICE_DELETE_TABLES,
	PUBLIC_NO_ACCESS_TABLES,
	PUBLIC_WRITE_TABLES,
	WORKER_WRITE_TABLES,
} from "../../../src/db/runtime_role.js";
import { missingSchemaColumns } from "../../../src/db/schema_check.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

// These tests prove the checker's LOGIC against PGlite's catalog. They are in addition to
// the real-PostgreSQL tests in tests/postgres/runtime_role.pgtest.ts and are NOT the
// PostgreSQL proof: that PostgreSQL enforces the grants stays BLOCKED until a server is given.
//
// The PGlite session user is the superuser `postgres`; it owns the database and every
// migrated table, and `public` belongs to pg_database_owner. The owner role passed to the
// checker is therefore a separate NOLOGIN role this test creates. Every role lives only in
// this test's in-memory database, which is closed afterwards.

const RUNTIME = "w1_rt";
const OWNER = "w1_ow";
const roles = { runtime_role: RUNTIME, owner_role: OWNER };

let t: TestDatabase;
let pg: PGlite;

/** Raw parameterised queries: drizzle's `$client` is the PGlite instance underneath. */
function rawClient(database: TestDatabase): PGlite {
	const client = (database.db as unknown as { $client?: PGlite }).$client;
	if (client === undefined) throw new Error("test database exposes no $client");
	return client;
}

const q = async (statement: string, params: unknown[]) =>
	(await pg.query<Record<string, unknown>>(statement, params)).rows;

const grantClient = {
	query: async (text: string, values?: unknown[]) => ({
		rows: (await pg.query<Record<string, unknown>>(text, values ?? [])).rows,
	}),
};

async function privilege(table: string, kind: string): Promise<unknown> {
	const rows = await q("select has_table_privilege($1, $2, $3) as p", [
		RUNTIME,
		table,
		kind,
	]);
	return rows[0]?.p;
}

beforeEach(async () => {
	t = await createTestDatabase();
	pg = rawClient(t);
	await q(`CREATE ROLE ${RUNTIME} NOLOGIN`, []);
	await q(`CREATE ROLE ${OWNER} NOLOGIN`, []);
});

afterEach(async () => {
	await t.close();
});

describe("checkRuntimeRole on PGlite", () => {
	test("a plain NOLOGIN role has no problems", async () => {
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
	});

	test("a SUPERUSER role is reported as superuser first", async () => {
		await q(`ALTER ROLE ${RUNTIME} SUPERUSER`, []);
		const problems = await checkRuntimeRole(q, roles);
		expect(problems.length).toBeGreaterThan(0);
		expect(problems[0]).toBe("superuser");
	});

	test("a CREATEROLE role is reported as createrole", async () => {
		await q(`ALTER ROLE ${RUNTIME} CREATEROLE`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual(["createrole"]);
	});

	test("a CREATEDB role is reported as createdb", async () => {
		await q(`ALTER ROLE ${RUNTIME} CREATEDB`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual(["createdb"]);
	});

	test("a BYPASSRLS role is reported as bypassrls", async () => {
		await q(`ALTER ROLE ${RUNTIME} BYPASSRLS`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual(["bypassrls"]);
	});

	test("a member of the owner role is reported as member_of_owner", async () => {
		await q(`GRANT ${OWNER} TO ${RUNTIME}`, []);
		// The brief asks for "contains". Here the owner role owns neither the database nor
		// `public` (postgres and pg_database_owner do), so membership brings no CREATE and
		// no ownership: the exact list is the observed ["member_of_owner"].
		expect(await checkRuntimeRole(q, roles)).toEqual(["member_of_owner"]);
	});

	test("CREATE on public granted to the role is reported as create_on_public", async () => {
		await q(`GRANT CREATE ON SCHEMA public TO ${RUNTIME}`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual(["create_on_public"]);
	});

	test("the owner of a public table is reported as owns_tables", async () => {
		await q("CREATE TABLE w1_owned (id int)", []);
		await q(`ALTER TABLE w1_owned OWNER TO ${RUNTIME}`, []);
		// Amendment 2 (B1, B7 L): the table is an object owned by a member role (the runtime
		// role itself) other than the owner role, so owns_objects too. And a table's owner
		// implicitly holds every privilege on it, DELETE, TRUNCATE, TRIGGER and REFERENCES
		// included, on an ordinary table in public: excess_table_privileges. B7 L names only
		// the first two; the third follows from B1's own definition (observed on PGlite).
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"owns_tables",
			"owns_objects",
			"excess_table_privileges",
		]);
	});

	// Review M1 (2026-12-13): reading a pairing-code digest is a step into the owner's world.
	test("SELECT on a phone table is reported as reads_phone_secrets", async () => {
		await q(
			`GRANT SELECT ON owner_agent_phone_pairing_codes TO ${RUNTIME}`,
			[],
		);
		expect(await checkRuntimeRole(q, roles)).toEqual(["reads_phone_secrets"]);
		await q(
			`REVOKE SELECT ON owner_agent_phone_pairing_codes FROM ${RUNTIME}`,
			[],
		);
		await q(
			`GRANT SELECT (code_sha256) ON owner_agent_phone_pairing_codes TO ${RUNTIME}`,
			[],
		);
		expect(await checkRuntimeRole(q, roles)).toEqual(["reads_phone_secrets"]);
		await q(
			`REVOKE SELECT (code_sha256) ON owner_agent_phone_pairing_codes FROM ${RUNTIME}`,
			[],
		);
		await q(`GRANT SELECT ON owner_agent_phone_devices TO PUBLIC`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual(["reads_phone_secrets"]);
		await q(`REVOKE SELECT ON owner_agent_phone_devices FROM PUBLIC`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
	});

	// Review F-2 (2026-12-13, D-161): the owner's drafts, invoices, routines and style are not the
	// public role's to read; the office role's they are.
	test("any privilege on an owner record is reads_owner_records for a public role, nothing for an office one", async () => {
		await q(`GRANT SELECT ON connection_drafts TO ${RUNTIME}`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual(["reads_owner_records"]);
		expect(await checkRuntimeRole(q, roles, "public")).toEqual([
			"reads_owner_records",
		]);
		expect(await checkRuntimeRole(q, roles, "office")).toEqual([]);
		await q(`REVOKE SELECT ON connection_drafts FROM ${RUNTIME}`, []);
		await q(
			`GRANT SELECT (customer_email) ON connection_invoices TO ${RUNTIME}`,
			[],
		);
		expect(await checkRuntimeRole(q, roles)).toEqual(["reads_owner_records"]);
		await q(
			`REVOKE SELECT (customer_email) ON connection_invoices FROM ${RUNTIME}`,
			[],
		);
		// By prefix: a style table, through PUBLIC.
		await q("GRANT SELECT ON writing_style_observations TO PUBLIC", []);
		expect(await checkRuntimeRole(q, roles)).toEqual(["reads_owner_records"]);
		await q("REVOKE SELECT ON writing_style_observations FROM PUBLIC", []);
		await q(`GRANT INSERT ON owner_routine_runs TO ${RUNTIME}`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual(["reads_owner_records"]);
		await q(`REVOKE INSERT ON owner_routine_runs FROM ${RUNTIME}`, []);
		// Booking's calendar tables are not owner records.
		await q(`GRANT SELECT ON connections, connection_busy TO ${RUNTIME}`, []);
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
	});

	// FL-227 (D-162): DELETE on the office's five tables is the office role's; anywhere else, and
	// TRUNCATE anywhere, it is excess for both kinds.
	test("DELETE on the office's tables is nothing for an office role, deletes_office_records for a public one", async () => {
		await q(`GRANT DELETE ON connection_busy TO ${RUNTIME}`, []);
		expect(await checkRuntimeRole(q, roles, "office")).toEqual([]);
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"deletes_office_records",
		]);
		await q(`REVOKE DELETE ON connection_busy FROM ${RUNTIME}`, []);
		// Through PUBLIC too; on an owner record the public role also may not read.
		await q("GRANT DELETE ON writing_style_observations TO PUBLIC", []);
		expect(await checkRuntimeRole(q, roles, "office")).toEqual([]);
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"reads_owner_records",
			"deletes_office_records",
		]);
		await q("REVOKE DELETE ON writing_style_observations FROM PUBLIC", []);
		for (const grant of [
			"DELETE ON contacts",
			"DELETE ON connections",
			"DELETE ON writing_style_settings",
			"DELETE ON audit_events",
			"TRUNCATE ON connection_busy",
			"TRIGGER ON connection_drafts",
			"REFERENCES ON connection_seen",
		]) {
			await q(`GRANT ${grant} TO ${RUNTIME}`, []);
			expect(await checkRuntimeRole(q, roles, "office"), grant).toEqual([
				"excess_table_privileges",
			]);
			expect(await checkRuntimeRole(q, roles), grant).toContain(
				"excess_table_privileges",
			);
			await q(`REVOKE ${grant} FROM ${RUNTIME}`, []);
		}
		expect(await checkRuntimeRole(q, roles, "office")).toEqual([]);
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
	});

	test("a role that does not exist is reported as not_found", async () => {
		expect(
			await checkRuntimeRole(q, {
				runtime_role: "w1_absent",
				owner_role: OWNER,
			}),
		).toEqual(["not_found"]);
	});
});

describe("applyRuntimeGrants on PGlite", () => {
	test("a CREATEROLE runtime role is refused before applying and nothing is granted", async () => {
		await q(`ALTER ROLE ${RUNTIME} CREATEROLE`, []);
		expect(await applyRuntimeGrants(grantClient, roles)).toEqual({
			ok: false,
			stage: "before",
			problems: ["createrole"],
		});
		expect(await privilege("audit_events", "INSERT")).toBe(false);
	});

	test("a safe runtime role gets the ten statements: INSERT and SELECT but no UPDATE on the append-only tables", async () => {
		// ALTER DEFAULT PRIVILEGES FOR ROLE "w1_ow" succeeds here because the session user is
		// a superuser (no membership in w1_ow is needed).
		expect(await applyRuntimeGrants(grantClient, roles)).toEqual({
			ok: true,
			statements: 10,
		});
		for (const table of ["audit_events", "negotiation_events"]) {
			expect(await privilege(table, "INSERT"), `${table} INSERT`).toBe(true);
			expect(await privilege(table, "SELECT"), `${table} SELECT`).toBe(true);
			expect(await privilege(table, "UPDATE"), `${table} UPDATE`).toBe(false);
		}
		expect(await privilege("contacts", "UPDATE")).toBe(true);
	});

	// L7 (review of 2026-11-24): the list is the database's own, so no table is missed.
	test("only the tables of the public processes are written by the runtime role, and the database says so", async () => {
		await applyRuntimeGrants(grantClient, roles);
		const { rows } = await pg.query<{ relname: string }>(
			"select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'",
		);
		expect(rows.length).toBeGreaterThan(60);
		const open: readonly string[] = [
			...PUBLIC_WRITE_TABLES,
			...WORKER_WRITE_TABLES,
		];
		const appendOnly: readonly string[] = APPEND_ONLY_TABLES;
		for (const { relname } of rows) {
			const may = open.includes(relname);
			expect(await privilege(relname, "SELECT"), relname).toBe(
				!noAccessTables("public").includes(relname),
			);
			expect(await privilege(relname, "INSERT"), relname).toBe(may);
			expect(await privilege(relname, "UPDATE"), relname).toBe(
				may && !appendOnly.includes(relname),
			);
		}
		await q(`SET ROLE ${RUNTIME}`, []);
		await expect(
			q("update owner_agent_approvals set state = 'approved'", []),
		).rejects.toThrow(/permission denied/);
		await q("RESET ROLE", []);
	});

	// F-02, in `pnpm check` too: the proof on a real server is tests/postgres/heartbeats_role.pgtest.ts.
	// Catches: grants with no row rule (every row writable), and a rule that names one role only.
	test("the granted role writes the worker's row and not the clock's; the office writes both", async () => {
		const clock =
			"insert into process_heartbeats (name, updated_at) values ('follow_up_clock', now())";
		const worker =
			"insert into process_heartbeats (name, state, updated_at) values ('delivery_worker', 'off', now())";
		await applyRuntimeGrants(grantClient, roles);
		await q(`SET ROLE ${RUNTIME}`, []);
		await expect(q(clock, [])).rejects.toThrow(/row-level security/);
		await q(worker, []);
		await q("RESET ROLE", []);
		await q("delete from process_heartbeats", []);
		await applyRuntimeGrants(grantClient, roles, "office");
		await q(`SET ROLE ${RUNTIME}`, []);
		await q(clock, []);
		await q(worker, []);
		await q("RESET ROLE", []);
		expect(
			await q("select count(*)::int as n from process_heartbeats", []),
		).toEqual([{ n: 2 }]);
	});

	test("the office role writes the owner's records, not the owner agent's, and owns nothing", async () => {
		expect(await applyRuntimeGrants(grantClient, roles, "office")).toEqual({
			ok: true,
			statements: 10,
		});
		for (const table of ["invoices", "stock_items", "outbound_approvals"])
			expect(await privilege(table, "UPDATE"), table).toBe(true);
		expect(await privilege("owner_agent_approvals", "INSERT")).toBe(false);
		expect(await privilege("audit_events", "UPDATE")).toBe(false);
		// A role that was the office's loses it when it is given the public grants.
		await applyRuntimeGrants(grantClient, roles);
		expect(await privilege("invoices", "UPDATE")).toBe(false);
	});

	// Review M1 (2026-12-13): neither kind can read a pairing-code or device-token digest.
	test.each(["public", "office"] as const)(
		"the %s role cannot read, write or reference the phone tables, and the database refuses it",
		async (kind) => {
			// A role granted before the ninth statement existed: SELECT on every table.
			await q(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${RUNTIME}`, []);
			expect(await applyRuntimeGrants(grantClient, roles, kind)).toEqual({
				ok: true,
				statements: 10,
			});
			for (const table of NO_ACCESS_TABLES)
				for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "REFERENCES"])
					expect(await privilege(table, p), `${table} ${p}`).toBe(false);
			expect(await checkRuntimeRole(q, roles, kind)).toEqual([]);
			await q(`SET ROLE ${RUNTIME}`, []);
			try {
				for (const read of [
					"select code_sha256 from owner_agent_phone_pairing_codes",
					"select token_sha256 from owner_agent_phone_devices",
					"select count(*) from owner_agent_phone_devices",
				])
					await expect(q(read, []), read).rejects.toThrow(/permission denied/);
				// Everything else it reads as before.
				await q("select count(*) from owner_agent_approvals", []);
				await q("select count(*) from contacts", []);
				// The schema gate still sees the phone tables' columns (from pg_attribute), so the
				// brain, the site and the admin start on such a role.
				expect(await missingSchemaColumns(t.db)).toEqual([]);
			} finally {
				await q("RESET ROLE", []);
			}
		},
	);

	// Review F-2 (2026-12-13, D-161), as the database enforces it.
	test("the public role cannot read the owner's records but reads booking's calendar; the office reads and writes them", async () => {
		// A role granted before D-161: SELECT on every table.
		await q(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${RUNTIME}`, []);
		expect(await checkRuntimeRole(q, roles)).toContain("reads_owner_records");
		expect(await applyRuntimeGrants(grantClient, roles)).toEqual({
			ok: true,
			statements: 10,
		});
		expect(PUBLIC_NO_ACCESS_TABLES.length).toBe(14); // seven, three of D-167 (reviews, replies, weekly brief settings), the owner's job notes (D-168), a job's checklist, its templates and time entries (D-185, D-186)
		for (const table of PUBLIC_NO_ACCESS_TABLES)
			for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "REFERENCES"])
				expect(await privilege(table, p), `${table} ${p}`).toBe(false);
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
		await q(`SET ROLE ${RUNTIME}`, []);
		try {
			for (const table of PUBLIC_NO_ACCESS_TABLES)
				await expect(
					q(`select count(*) from ${table}`, []),
					table,
				).rejects.toThrow(/permission denied/);
			await q("select count(*) from connections", []);
			await q("select count(*) from connection_busy", []);
			expect(await missingSchemaColumns(t.db)).toEqual([]);
		} finally {
			await q("RESET ROLE", []);
		}
		expect(await applyRuntimeGrants(grantClient, roles, "office")).toEqual({
			ok: true,
			statements: 10,
		});
		for (const table of PUBLIC_NO_ACCESS_TABLES)
			for (const p of ["SELECT", "INSERT", "UPDATE"])
				expect(await privilege(table, p), `office ${table} ${p}`).toBe(true);
		expect(await checkRuntimeRole(q, roles, "office")).toEqual([]);
	});

	// FL-227 (D-162), as the database enforces it: the office deletes from its five tables and
	// nowhere else; a role given the public grants afterwards deletes nowhere.
	test("the office role deletes from exactly its five tables; given the public grants it deletes nowhere", async () => {
		expect(await applyRuntimeGrants(grantClient, roles, "office")).toEqual({
			ok: true,
			statements: 10,
		});
		const { rows } = await pg.query<{ relname: string }>(
			"select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'",
		);
		const mine: readonly string[] = OFFICE_DELETE_TABLES;
		for (const { relname } of rows) {
			expect(await privilege(relname, "DELETE"), relname).toBe(
				mine.includes(relname),
			);
			expect(await privilege(relname, "TRUNCATE"), relname).toBe(false);
		}
		await q(`SET ROLE ${RUNTIME}`, []);
		try {
			for (const table of OFFICE_DELETE_TABLES)
				await q(`delete from ${table}`, []);
			for (const table of ["contacts", "connections", "audit_events"])
				await expect(q(`delete from ${table}`, []), table).rejects.toThrow(
					/permission denied/,
				);
			await expect(q("truncate connection_busy", [])).rejects.toThrow(
				/permission denied/,
			);
		} finally {
			await q("RESET ROLE", []);
		}
		expect(await checkRuntimeRole(q, roles, "office")).toEqual([]);
		// A role that was the office's: the public grants take DELETE back (fixed, not refused).
		expect(await applyRuntimeGrants(grantClient, roles)).toEqual({
			ok: true,
			statements: 10,
		});
		for (const table of OFFICE_DELETE_TABLES)
			expect(await privilege(table, "DELETE"), table).toBe(false);
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
	});
});
