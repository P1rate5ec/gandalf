import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, test } from "vitest";
import { type Database, migrate } from "../../../src/db/client.js";
import {
	applyRuntimeGrants,
	checkRuntimeRole,
} from "../../../src/db/runtime_role.js";
import * as schema from "../../../src/db/schema.js";
import { createTestDatabase } from "../../support/db.js";

// Amendment 3 (C3): objects owned by a predefined role. PostgreSQL records no pg_shdepend
// row for an owner that is a pinned (predefined) role, so a pg_shdepend sweep alone cannot
// see a function or type handed to, say, pg_monitor. These tests prove the checker's LOGIC
// against PGlite's catalog. They are in addition to the real-PostgreSQL tests
// (tests/postgres/runtime_role_predefined_owner.pgtest.ts) and are NOT the PostgreSQL proof,
// which stays BLOCKED until a server is given.
//
// P1 to P3 use the migrated test database, where the session user `postgres` (a superuser)
// owns everything; the owner role passed to the checker is a separate NOLOGIN role. P4
// builds its own database the way the real harness does: a NOLOGIN owner role owns the
// database and runs the migrations. Each test has its own in-memory database, closed
// afterwards, so every role it creates goes with it.

const RUNTIME = "w1_rt";
const OWNER = "w1_ow";
const roles = { runtime_role: RUNTIME, owner_role: OWNER };

let pg: PGlite | undefined;

const q = async (statement: string, params: unknown[] = []) => {
	if (pg === undefined) throw new Error("no database");
	return (await pg.query<Record<string, unknown>>(statement, params)).rows;
};

const grantClient = {
	query: async (text: string, values?: unknown[]) => ({
		rows: await q(text, values ?? []),
	}),
};

/** The migrated test database, plus the two NOLOGIN roles. */
async function openTestDatabase(): Promise<void> {
	const t = await createTestDatabase();
	const client = (t.db as unknown as { $client?: PGlite }).$client;
	if (client === undefined) throw new Error("test database exposes no $client");
	pg = client;
	await q(`CREATE ROLE ${RUNTIME} NOLOGIN`);
	await q(`CREATE ROLE ${OWNER} NOLOGIN`);
}

/** "ok" or the SQLSTATE, with the runtime role's privileges; the role is reset afterwards. */
async function asRuntime(statement: string): Promise<string> {
	try {
		await q(`SET ROLE ${RUNTIME}`);
		await q(statement);
		return "ok";
	} catch (e) {
		const code = (e as { code?: unknown }).code;
		if (typeof code === "string") return code;
		throw e;
	} finally {
		await q("RESET ROLE");
	}
}

async function appendOnlyTriggerCount(): Promise<unknown> {
	const rows = await q(
		"select count(*)::int as n from pg_trigger where tgname in ('audit_events_append_only', 'audit_events_no_truncate', 'negotiation_events_append_only', 'negotiation_events_no_truncate')",
	);
	return rows[0]?.n;
}

afterEach(async () => {
	await pg?.close();
	pg = undefined;
});

describe("checkRuntimeRole and objects owned by a predefined role (PGlite)", () => {
	test("P1: the trigger function owned by pg_monitor, runtime a member", async () => {
		await openTestDatabase();
		await q("ALTER FUNCTION reject_append_only_change() OWNER TO pg_monitor");
		await q(`GRANT pg_monitor TO ${RUNTIME}`);
		// owns_objects (C1): pg_monitor is a member role with oid < 16384 that owns a
		// routine in public. Nothing else: pg_monitor and the roles it contains
		// (pg_read_all_settings, pg_read_all_stats, pg_stat_scan_tables) are not in the
		// privileged list and hold no table, schema, database or parameter privilege here.
		expect(await checkRuntimeRole(q, roles)).toEqual(["owns_objects"]);
		expect(await applyRuntimeGrants(grantClient, roles)).toEqual({
			ok: false,
			stage: "before",
			problems: ["owns_objects"],
		});
		// Why it matters: through pg_monitor the runtime role owns the function, and
		// CASCADE drops all four append-only triggers with it.
		expect(await appendOnlyTriggerCount()).toBe(4);
		expect(
			await asRuntime("DROP FUNCTION reject_append_only_change() CASCADE"),
		).toBe("ok");
		expect(await appendOnlyTriggerCount()).toBe(0);
	});

	test("P2: the type actor_type owned by pg_read_all_stats, runtime a member", async () => {
		await openTestDatabase();
		await q("ALTER TYPE actor_type OWNER TO pg_read_all_stats");
		await q(`GRANT pg_read_all_stats TO ${RUNTIME}`);
		// owns_objects (C1): a member role with oid < 16384 owns a type in public.
		// pg_read_all_stats is not in the privileged list and has no other privilege here.
		expect(await checkRuntimeRole(q, roles)).toEqual(["owns_objects"]);
		// Why it matters: DROP TYPE ... CASCADE drops audit_events.actor_type with it.
		expect(await asRuntime("DROP TYPE actor_type CASCADE")).toBe("ok");
	});

	test("P3: control: a member of pg_monitor that owns nothing has no problems", async () => {
		await openTestDatabase();
		await q(`GRANT pg_monitor TO ${RUNTIME}`);
		// Predefined roles own nothing by default, and pg_monitor is not a privileged role,
		// so membership alone is not a problem.
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
	});

	test("P4: control: the correct setup has no problems before, after and on a re-run", async () => {
		// As the real harness: a NOLOGIN owner role owns the database and every migrated
		// object; the runtime role is new. The grants run as the owner (SET ROLE).
		pg = new PGlite({ extensions: { btree_gist } });
		await pg.waitReady;
		const database = (await q("select current_database() as d"))[0]?.d;
		if (typeof database !== "string" || !/^[a-z0-9_]+$/.test(database)) {
			throw new Error("unexpected database name");
		}
		await q(`CREATE ROLE ${OWNER} NOLOGIN`);
		await q(`CREATE ROLE ${RUNTIME} NOLOGIN`);
		await q(`ALTER DATABASE "${database}" OWNER TO ${OWNER}`);
		await q(`SET ROLE ${OWNER}`);
		await migrate(drizzle(pg, { schema }) as unknown as Database);
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
		for (const run of ["first", "re-run"]) {
			expect(await applyRuntimeGrants(grantClient, roles), run).toEqual({
				ok: true,
				statements: 10,
			});
			expect(await checkRuntimeRole(q, roles), run).toEqual([]);
		}
		await q("RESET ROLE");
	});
});
