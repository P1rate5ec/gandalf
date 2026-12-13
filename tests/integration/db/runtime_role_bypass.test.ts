import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	applyRuntimeGrants,
	checkRuntimeRole,
} from "../../../src/db/runtime_role.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

// Amendment 2 (B7): one case per configuration A to M of the Task 6 review, each a role
// setup the first checker called safe ([]) that can still weaken the append-only audit
// trail. These tests prove the checker's LOGIC against PGlite's catalog. They are in
// addition to the real-PostgreSQL tests (tests/postgres/runtime_role_bypass.pgtest.ts) and
// are NOT the PostgreSQL proof, which stays BLOCKED until a server is given.
//
// The PGlite session user is the superuser `postgres`; it owns the database and every
// migrated object, and `public` belongs to pg_database_owner. The owner role passed to the
// checker is a separate NOLOGIN role (`postgres` in case G, where the owner's own session
// must run the statements). Each test has its own in-memory database, closed afterwards, so
// no case depends on another. Where a bypass is shown, it runs after `SET ROLE w1_rt`, so
// the privilege checks are the runtime role's. A bypass that needs `SET ROLE` to a role the
// runtime role is a member of WITHOUT inheritance is not shown: the session user here is a
// superuser, which may SET ROLE to anything, so it would prove nothing about the runtime role.

const RUNTIME = "w1_rt";
const OWNER = "w1_ow";
const roles = { runtime_role: RUNTIME, owner_role: OWNER };

let t: TestDatabase;
let pg: PGlite;

function rawClient(database: TestDatabase): PGlite {
	const client = (database.db as unknown as { $client?: PGlite }).$client;
	if (client === undefined) throw new Error("test database exposes no $client");
	return client;
}

const q = async (statement: string, params: unknown[] = []) =>
	(await pg.query<Record<string, unknown>>(statement, params)).rows;

const grantClient = {
	query: async (text: string, values?: unknown[]) => ({
		rows: await q(text, values ?? []),
	}),
};

/** "ok" or the SQLSTATE of the first statement that fails. */
async function sqlState(statements: string[]): Promise<string> {
	for (const statement of statements) {
		try {
			await q(statement);
		} catch (e) {
			const code = (e as { code?: unknown }).code;
			if (typeof code === "string") return code;
			throw e;
		}
	}
	return "ok";
}

/** The statements with the runtime role's privileges; the session is reset afterwards. */
async function asRuntime(...statements: string[]): Promise<string> {
	try {
		return await sqlState([`SET ROLE ${RUNTIME}`, ...statements]);
	} finally {
		await q("RESET ROLE");
		await q("RESET session_replication_role");
	}
}

async function privilege(table: string, kind: string): Promise<unknown> {
	const rows = await q("select has_table_privilege($1, $2, $3) as p", [
		RUNTIME,
		table,
		kind,
	]);
	return rows[0]?.p;
}

async function seedAuditRow(): Promise<void> {
	await q(
		"insert into audit_events (actor_type, action) values ('system', 'w1_seed')",
	);
}

beforeEach(async () => {
	t = await createTestDatabase();
	pg = rawClient(t);
	await q(`CREATE ROLE ${RUNTIME} NOLOGIN`);
	await q(`CREATE ROLE ${OWNER} NOLOGIN`);
});

afterEach(async () => {
	await t.close();
});

describe("checkRuntimeRole refuses what the first checker called safe (PGlite)", () => {
	test("A: member of a third role that owns audit_events, with inheritance", async () => {
		await q("CREATE ROLE w1_third NOLOGIN");
		await q("ALTER TABLE audit_events OWNER TO w1_third");
		await q(`GRANT w1_third TO ${RUNTIME}`);
		// w1_third is a member role and owns audit_events (owns_objects); as its owner it
		// holds DELETE, TRUNCATE, TRIGGER and REFERENCES on it (excess_table_privileges).
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"owns_objects",
			"excess_table_privileges",
		]);
		await seedAuditRow();
		expect(
			await asRuntime(
				"DROP TRIGGER audit_events_append_only ON audit_events",
				"DELETE FROM audit_events",
			),
		).toBe("ok");
	});

	test("A: member of a third role that owns audit_events, WITH INHERIT FALSE", async () => {
		await q("CREATE ROLE w1_third NOLOGIN");
		await q("ALTER TABLE audit_events OWNER TO w1_third");
		await q(`GRANT w1_third TO ${RUNTIME} WITH INHERIT FALSE`);
		// Membership without inheritance is still membership (pg_has_role MEMBER), reachable by
		// SET ROLE; B1 checks every member role's own privileges, so the list is the same.
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"owns_objects",
			"excess_table_privileges",
		]);
	});

	test("B: the runtime role owns the trigger function", async () => {
		await q(`ALTER FUNCTION reject_append_only_change() OWNER TO ${RUNTIME}`);
		expect(await checkRuntimeRole(q, roles)).toEqual(["owns_objects"]);
		// Dropping a function CASCADE drops the triggers that depend on it, whoever owns them.
		expect(
			await asRuntime("DROP FUNCTION reject_append_only_change() CASCADE"),
		).toBe("ok");
	});

	test("C: the runtime role owns the type actor_type", async () => {
		await q(`ALTER TYPE actor_type OWNER TO ${RUNTIME}`);
		expect(await checkRuntimeRole(q, roles)).toEqual(["owns_objects"]);
		// DROP TYPE ... CASCADE drops the audit_events.actor_type column with it.
		expect(await asRuntime("DROP TYPE actor_type CASCADE")).toBe("ok");
	});

	test("D: DELETE, TRUNCATE to PUBLIC; SET on session_replication_role", async () => {
		await q("GRANT DELETE, TRUNCATE ON audit_events TO PUBLIC");
		// The runtime role holds DELETE and TRUNCATE through PUBLIC.
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"excess_table_privileges",
		]);
		await q("REVOKE DELETE, TRUNCATE ON audit_events FROM PUBLIC");
		await q(`GRANT SET ON PARAMETER session_replication_role TO ${RUNTIME}`);
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"can_set_replication_role",
		]);
		// Both together. Task 3b Part B: after 0005 the triggers are ENABLE ALWAYS, so they fire
		// in replica mode too and the delete is refused by the trigger (23001; was "ok").
		await q("GRANT DELETE, TRUNCATE ON audit_events TO PUBLIC");
		await seedAuditRow();
		expect(await asRuntime("DELETE FROM audit_events")).toBe("23001");
		expect(
			await asRuntime(
				"SET session_replication_role = replica",
				"DELETE FROM audit_events",
			),
		).toBe("23001");
	});

	test("E: member of pg_write_all_data", async () => {
		await q(`GRANT pg_write_all_data TO ${RUNTIME}`);
		// The brief asks for "contains member_of_privileged". pg_write_all_data also holds
		// UPDATE and DELETE on every table, so it is excess_table_privileges as well.
		// reads_phone_secrets: the phone tables are among every table (review M1, 2026-12-13), and
		// reads_owner_records the owner's records (review F-2, D-161), and deletes_office_records
		// its DELETE on the office's five tables, which a public role may not hold (D-162).
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"member_of_privileged",
			"excess_table_privileges",
			"reads_phone_secrets",
			"reads_owner_records",
			"deletes_office_records",
		]);
		await seedAuditRow();
		// The DELETE privilege is real: only the trigger stops it now (23001, not 42501).
		expect(await asRuntime("DELETE FROM audit_events")).toBe("23001");
	});

	test("F: CREATE on public held by a role granted WITH INHERIT FALSE", async () => {
		await q("CREATE ROLE w1_creator NOLOGIN");
		await q("GRANT CREATE ON SCHEMA public TO w1_creator");
		await q(`GRANT w1_creator TO ${RUNTIME} WITH INHERIT FALSE`);
		// has_schema_privilege of the runtime role alone is false here; w1_creator's is true.
		expect(await checkRuntimeRole(q, roles)).toEqual(["create_on_public"]);
	});

	test("G: CREATE on the database", async () => {
		const database = await currentDatabase();
		await q(`GRANT CREATE ON DATABASE "${database}" TO ${RUNTIME}`);
		expect(await checkRuntimeRole(q, roles)).toEqual(["create_on_database"]);
		// The runtime role can create a schema, for example one named after the owner role.
		expect(await asRuntime("CREATE SCHEMA w1_decoy")).toBe("ok");
	});

	test("G: a decoy schema on the owner's search_path cannot take the UPDATE revoke", async () => {
		// The owner here is `postgres`, the session user that owns the tables, so "$user"
		// in the search_path resolves to the decoy schema "postgres".
		const decoyRoles = { runtime_role: RUNTIME, owner_role: "postgres" };
		const database = await currentDatabase();
		await q("CREATE SCHEMA postgres");
		await q("CREATE TABLE postgres.audit_events (id int)");
		await q("CREATE TABLE postgres.negotiation_events (id int)");
		await q('SET search_path = "$user", public');
		await q(`GRANT CREATE ON DATABASE "${database}" TO ${RUNTIME}`);
		expect(await applyRuntimeGrants(grantClient, decoyRoles)).toEqual({
			ok: false,
			stage: "before",
			problems: ["create_on_database"],
		});
		expect(await privilege("public.audit_events", "UPDATE")).toBe(false);
		// With the grant removed and the decoy left in place, the statements still revoke
		// UPDATE on the real tables (B2: statement 4 names the schema).
		await q(`REVOKE CREATE ON DATABASE "${database}" FROM ${RUNTIME}`);
		expect(await applyRuntimeGrants(grantClient, decoyRoles)).toEqual({
			ok: true,
			statements: 10,
		});
		expect(await privilege("public.audit_events", "UPDATE")).toBe(false);
		expect(await privilege("public.negotiation_events", "UPDATE")).toBe(false);
	});

	test("H: TRIGGER on audit_events", async () => {
		await q(`GRANT TRIGGER ON audit_events TO ${RUNTIME}`);
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"excess_table_privileges",
		]);
		expect(
			await asRuntime(
				"CREATE TRIGGER w1_trg BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_append_only_change()",
			),
		).toBe("ok");
	});

	test("I: default privileges granting DELETE on tables in public to PUBLIC", async () => {
		await q(
			"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT DELETE ON TABLES TO PUBLIC",
		);
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"unsafe_default_privileges",
		]);
		// The next table the owner creates gives the runtime role DELETE on it.
		await q("CREATE TABLE w1_new (id int)");
		expect(await asRuntime("DELETE FROM w1_new")).toBe("ok");
	});

	test("I: default privileges for all schemas granting TRUNCATE to PUBLIC", async () => {
		await q("ALTER DEFAULT PRIVILEGES GRANT TRUNCATE ON TABLES TO PUBLIC");
		// An all-schemas entry holds the owner's full default ACL as well; the owner
		// (postgres) is not a member role, so only PUBLIC's TRUNCATE counts.
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"unsafe_default_privileges",
		]);
	});

	test("J: member of pg_maintain", async () => {
		await q(`GRANT pg_maintain TO ${RUNTIME}`);
		// The brief asks for "contains member_of_privileged". pg_maintain holds MAINTAIN on
		// every table; the server has MAINTAIN (PostgreSQL 18), so excess_table_privileges too.
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"member_of_privileged",
			"excess_table_privileges",
		]);
		await q("BEGIN");
		try {
			// MAINTAIN allows an ACCESS EXCLUSIVE lock: every audit write would wait.
			expect(
				await asRuntime("LOCK TABLE audit_events IN ACCESS EXCLUSIVE MODE"),
			).toBe("ok");
		} finally {
			await q("ROLLBACK");
		}
	});

	test("J: the REPLICATION attribute", async () => {
		await q(`ALTER ROLE ${RUNTIME} REPLICATION`);
		expect(await checkRuntimeRole(q, roles)).toEqual(["replication"]);
	});

	test("K: an append-only trigger disabled, or in REPLICA state", async () => {
		await seedAuditRow();
		const update = "UPDATE audit_events SET action = 'x'";
		// Shown as the session user: triggers fire for a superuser too, so 23001 is the
		// trigger's refusal, and "ok" means the protection is gone.
		expect(await sqlState([update])).toBe("23001");
		await q(
			"ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only",
		);
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
		expect(await sqlState([update])).toBe("ok");
		await q(
			"ALTER TABLE audit_events ENABLE REPLICA TRIGGER audit_events_append_only",
		);
		// A REPLICA trigger fires only when session_replication_role = replica.
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
		expect(await sqlState([update])).toBe("ok");
	});

	// Task 3b Part C: only tgenabled 'A' on public.reject_append_only_change passes.
	test("K: an append-only trigger set back to plain ENABLE (state O) is reported", async () => {
		await seedAuditRow();
		await q("ALTER TABLE audit_events ENABLE TRIGGER audit_events_append_only");
		expect(await triggerState("audit_events_append_only")).toBe("O:true");
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
		// Why: an origin trigger does not fire in replica mode (shown as the session user).
		expect(
			await sqlState([
				"SET session_replication_role = replica",
				"DELETE FROM audit_events",
			]),
		).toBe("ok");
		await q("RESET session_replication_role");
	});

	test("K: an append-only trigger whose function was replaced by another function is reported", async () => {
		await seedAuditRow();
		const body =
			"RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END; $$";
		const replace = (fn: string) => [
			`CREATE OR REPLACE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
			// CREATE OR REPLACE TRIGGER resets the state to 'O'; set it back to ALWAYS, so
			// only the function is wrong.
			"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only",
		];
		await q(`CREATE FUNCTION w1_noop() ${body}`);
		for (const s of replace("w1_noop")) await q(s);
		expect(await triggerState("audit_events_append_only")).toBe("A:false");
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
		// A function with the right name in another schema is still another function.
		await q("CREATE SCHEMA w1_decoy");
		await q(`CREATE FUNCTION w1_decoy.reject_append_only_change() ${body}`);
		for (const s of replace("w1_decoy.reject_append_only_change")) await q(s);
		expect(await triggerState("audit_events_append_only")).toBe("A:false");
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
		// Why: the trigger fires and lets the delete through.
		expect(await sqlState(["DELETE FROM audit_events"])).toBe("ok");
	});

	test("K: the correct setup after 0005 reports [] before, after and on a re-run", async () => {
		for (const name of [
			"audit_events_append_only",
			"audit_events_no_truncate",
			"negotiation_events_append_only",
			"negotiation_events_no_truncate",
		])
			expect(await triggerState(name), name).toBe("A:true");
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
		for (const run of ["first", "re-run"]) {
			expect(await applyRuntimeGrants(grantClient, roles), run).toEqual({
				ok: true,
				statements: 10,
			});
			expect(await checkRuntimeRole(q, roles), run).toEqual([]);
		}
	});

	test("M: applyRuntimeGrants refuses before applying for a new problem and applies nothing", async () => {
		await q(`GRANT SET ON PARAMETER session_replication_role TO ${RUNTIME}`);
		expect(await applyRuntimeGrants(grantClient, roles)).toEqual({
			ok: false,
			stage: "before",
			problems: ["can_set_replication_role"],
		});
		expect(await privilege("audit_events", "INSERT")).toBe(false);
	});
});

/** "<tgenabled>:<runs public.reject_append_only_change>" for one trigger in public. */
async function triggerState(name: string): Promise<string> {
	const rows = await q(
		`select t.tgenabled as s, t.tgfoid = 'public.reject_append_only_change()'::regprocedure as f
		 from pg_trigger t join pg_class c on c.oid = t.tgrelid
		 where c.relnamespace = 'public'::regnamespace and t.tgname = $1`,
		[name],
	);
	if (rows.length !== 1)
		throw new Error(`trigger ${name}: ${rows.length} rows`);
	return `${String(rows[0]?.s)}:${String(rows[0]?.f)}`;
}

async function currentDatabase(): Promise<string> {
	const name = (await q("select current_database() as d"))[0]?.d;
	if (typeof name !== "string" || !/^[a-z0-9_]+$/.test(name)) {
		throw new Error("unexpected database name");
	}
	return name;
}
