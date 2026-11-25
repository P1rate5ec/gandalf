import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type GrantClient,
	runGrantRuntime,
} from "../../../src/cli/db_grant_runtime.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";
import { capture } from "./support.js";

// These tests prove the command's LOGIC (arguments, output, exit codes, the client always
// ended, the URL never printed) against PGlite's catalog through an injected `connect`.
// They are in addition to the real-PostgreSQL tests in tests/postgres/runtime_role.pgtest.ts
// and are NOT the PostgreSQL proof, which stays BLOCKED until a server is given.
//
// The PGlite session user is the superuser `postgres`; the owner role is a separate NOLOGIN
// role this test creates. Every role lives only in this test's in-memory database.

const RUNTIME = "w1_rt";
const OWNER = "w1_ow";
const ARGV = ["--runtime", RUNTIME, "--owner", OWNER];

// Distinctive placeholder parts, never a real host or credential. `connect` ignores the URL.
const URL_PARTS = ["w1urluser", "w1placeholderpw", "w1-url-host.invalid"];
const DATABASE_URL = `postgres://${URL_PARTS[0]}:${URL_PARTS[1]}@${URL_PARTS[2]}:5999/w1urldb`;
const ENV = { DATABASE_URL };

let t: TestDatabase;
let pg: PGlite;

function rawClient(database: TestDatabase): PGlite {
	const client = (database.db as unknown as { $client?: PGlite }).$client;
	if (client === undefined) throw new Error("test database exposes no $client");
	return client;
}

/** A connect spy over this test's PGlite; `end` is counted, the database stays open. */
function fakeConnect() {
	const calls: string[] = [];
	let ended = 0;
	const connect = async (connectionString: string): Promise<GrantClient> => {
		calls.push(connectionString);
		return {
			query: async (text: string, values?: unknown[]) => ({
				rows: (await pg.query<Record<string, unknown>>(text, values ?? []))
					.rows,
			}),
			end: async () => {
				ended++;
			},
		};
	};
	return { connect, calls, ended: () => ended };
}

function expectNoUrl(out: string[], err: string[]): void {
	const all = [...out, ...err].join("");
	expect(all).not.toContain(DATABASE_URL);
	for (const part of URL_PARTS) expect(all).not.toContain(part);
}

beforeEach(async () => {
	t = await createTestDatabase();
	pg = rawClient(t);
	await pg.query(`CREATE ROLE ${RUNTIME} NOLOGIN`);
	await pg.query(`CREATE ROLE ${OWNER} NOLOGIN`);
});

afterEach(async () => {
	await t.close();
});

describe("runGrantRuntime", () => {
	test("a missing --owner exits 1 with a db:grant-runtime line and never connects", async () => {
		const io = capture();
		const spy = fakeConnect();
		expect(
			await runGrantRuntime(["--runtime", RUNTIME], ENV, io.io, spy.connect),
		).toBe(1);
		expect(io.err.join("")).toMatch(/^db:grant-runtime: /);
		expect(spy.calls).toHaveLength(0);
		expectNoUrl(io.out, io.err);
	});

	test("DATABASE_URL unset exits 1 and never connects", async () => {
		const io = capture();
		const spy = fakeConnect();
		expect(await runGrantRuntime(ARGV, {}, io.io, spy.connect)).toBe(1);
		expect(io.err.join("")).toMatch(/^db:grant-runtime: /);
		expect(spy.calls).toHaveLength(0);
	});

	test("an invalid role name exits 1 and never connects", async () => {
		const io = capture();
		const spy = fakeConnect();
		expect(
			await runGrantRuntime(
				["--runtime", "a;drop", "--owner", OWNER],
				ENV,
				io.io,
				spy.connect,
			),
		).toBe(1);
		expect(io.err.join("")).toMatch(/^db:grant-runtime: /);
		expect(spy.calls).toHaveLength(0);
		expectNoUrl(io.out, io.err);
	});

	test("a CREATEROLE runtime role is refused before applying, and the client is ended", async () => {
		await pg.query(`ALTER ROLE ${RUNTIME} CREATEROLE`);
		const io = capture();
		const spy = fakeConnect();
		expect(await runGrantRuntime(ARGV, ENV, io.io, spy.connect)).toBe(1);
		expect(io.err.join("")).toBe(
			"db:grant-runtime: refused before applying: createrole\n",
		);
		expect(io.out.join("")).toBe("");
		expect(spy.calls).toEqual([DATABASE_URL]);
		expect(spy.ended()).toBe(1);
		expectNoUrl(io.out, io.err);
	});

	test("a safe runtime role gets the eight statements, and the client is ended", async () => {
		const io = capture();
		const spy = fakeConnect();
		expect(await runGrantRuntime(ARGV, ENV, io.io, spy.connect)).toBe(0);
		expect(io.out.join("")).toBe(
			`db:grant-runtime: 8 statements applied for ${RUNTIME}\n`,
		);
		expect(io.err.join("")).toBe("");
		expect(spy.calls).toEqual([DATABASE_URL]);
		expect(spy.ended()).toBe(1);
		expectNoUrl(io.out, io.err);
	});

	test("--office gives the inspection UI's grants; twice is refused", async () => {
		const io = capture();
		const spy = fakeConnect();
		expect(
			await runGrantRuntime([...ARGV, "--office"], ENV, io.io, spy.connect),
		).toBe(0);
		const rows = await pg.query<Record<string, unknown>>(
			"select has_table_privilege($1, 'invoices', 'UPDATE') as i, has_table_privilege($1, 'owner_agent_approvals', 'UPDATE') as a",
			[RUNTIME],
		);
		expect(rows.rows[0]).toEqual({ i: true, a: false });
		expect(
			await runGrantRuntime(
				[...ARGV, "--office", "--office"],
				ENV,
				io.io,
				spy.connect,
			),
		).toBe(1);
	});

	test("a connect that fails with the URL in its message exits 1 without printing the URL", async () => {
		const io = capture();
		const connect = async (connectionString: string): Promise<GrantClient> => {
			throw new Error(`could not connect to ${connectionString}`);
		};
		expect(await runGrantRuntime(ARGV, ENV, io.io, connect)).toBe(1);
		expect(io.err.join("")).toMatch(/^db:grant-runtime: failed \(/);
		expectNoUrl(io.out, io.err);
	});

	// Amendment 2 (B7).
	test("CREATE on public held directly by a role granted to runtime is rolled back after applying", async () => {
		// Statement 1 revokes only PUBLIC's CREATE, so w1_extra keeps its own grant.
		await pg.query("CREATE ROLE w1_extra NOLOGIN");
		await pg.query("GRANT CREATE ON SCHEMA public TO w1_extra");
		await pg.query(`GRANT w1_extra TO ${RUNTIME}`);
		const io = capture();
		const spy = fakeConnect();
		expect(await runGrantRuntime(ARGV, ENV, io.io, spy.connect)).toBe(1);
		expect(io.err.join("")).toBe(
			"db:grant-runtime: rolled back; still unsafe after the grants: create_on_public\n",
		);
		expect(io.out.join("")).toBe("");
		expect(spy.ended()).toBe(1);
		// No grant survives the rollback.
		const rows = await pg.query<Record<string, unknown>>(
			"select has_table_privilege($1, 'audit_events', 'INSERT') as i, has_table_privilege($1, 'contacts', 'SELECT') as s",
			[RUNTIME],
		);
		expect(rows.rows[0]).toEqual({ i: false, s: false });
		expectNoUrl(io.out, io.err);
	});

	test("a missing owner role is refused before applying with owner_role_not_found", async () => {
		const io = capture();
		const spy = fakeConnect();
		expect(
			await runGrantRuntime(
				["--runtime", RUNTIME, "--owner", "w1_no_such_owner"],
				ENV,
				io.io,
				spy.connect,
			),
		).toBe(1);
		expect(io.err.join("")).toBe(
			"db:grant-runtime: refused before applying: owner_role_not_found\n",
		);
		expect(io.out.join("")).toBe("");
		expect(spy.ended()).toBe(1);
		expectNoUrl(io.out, io.err);
	});

	test.each([
		["--runtime", "pg_runtime", "--owner", OWNER],
		["--runtime", RUNTIME, "--owner", "pg_database_owner"],
	])(
		"a pg_-prefixed role name is refused without connecting (%s %s %s %s)",
		async (...argv) => {
			const io = capture();
			const spy = fakeConnect();
			expect(await runGrantRuntime(argv, ENV, io.io, spy.connect)).toBe(1);
			expect(io.err.join("")).toMatch(/^db:grant-runtime: /);
			expect(spy.calls).toHaveLength(0);
			expectNoUrl(io.out, io.err);
		},
	);
});
