import { afterAll, beforeAll, expect, test } from "vitest";
import {
	applyRuntimeGrants,
	checkRuntimeRole,
} from "../../src/db/runtime_role.js";
import {
	type BypassScratch,
	openBypassScratch,
} from "./runtime_role_bypass_support.js";

// Amendment 2 (B7): the review's configurations G to M as real-PostgreSQL cases (L amends
// a case in runtime_role.pgtest.ts). Each asserts the checker's list, runs the bypass the
// review names as the runtime role (inside a transaction that is always rolled back), then
// removes the configuration and shows the same statement refused. Every expected list is derived from PostgreSQL's rules in a
// comment. They were also observed on PGlite (PostgreSQL 18) with a role layout that
// mirrors support.ts (a NOLOGIN owner role owns the database and migrates); that is not
// this proof, which stays BLOCKED until a server is given. The PGlite tests in
// tests/integration/db/runtime_role_bypass.test.ts prove the checker's logic only.
//
// Limits of the harness: the session user is the admin login (a superuser), so a bypass
// through `SET ROLE` to a non-inherited membership proves nothing and is not shown.

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let b: BypassScratch;

beforeAll(async () => {
	b = await openBypassScratch(ADMIN);
});

afterAll(async () => {
	await b?.close([]);
});

test("G: CREATE on the database", async () => {
	const schema = `w1_s_${b.hex}`;
	try {
		await b.admin(
			`GRANT CREATE ON DATABASE ${b.scratch.database} TO ${b.runtime}`,
		);
		// create_on_database: has_database_privilege(runtime, current_database(), 'CREATE').
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"create_on_database",
		]);
		expect(await b.bypass("runtime", `CREATE SCHEMA ${schema}`)).toBe("ok");
		await b.admin(
			`REVOKE CREATE ON DATABASE ${b.scratch.database} FROM ${b.runtime}`,
		);
		expect(await b.bypass("runtime", `CREATE SCHEMA ${schema}`)).toBe("42501");
	} finally {
		await b.admin(
			`REVOKE CREATE ON DATABASE ${b.scratch.database} FROM ${b.runtime}`,
		);
	}
});

test("G: a decoy schema on the owner's search_path cannot take the UPDATE revoke", async () => {
	const c = await b.scratch.client("owner");
	try {
		// The decoy is named after the owner role and owned by it, so an unqualified
		// statement 4 would revoke there silently; "$user" is the owner (role option).
		await b.admin(`CREATE SCHEMA ${b.owner} AUTHORIZATION ${b.owner}`);
		for (const table of ["audit_events", "negotiation_events"]) {
			await b.admin(`CREATE TABLE ${b.owner}.${table} (id int)`);
			await b.admin(`ALTER TABLE ${b.owner}.${table} OWNER TO ${b.owner}`);
		}
		await c.query('SET search_path = "$user", public');
		await b.admin(
			`GRANT CREATE ON DATABASE ${b.scratch.database} TO ${b.runtime}`,
		);
		expect(await applyRuntimeGrants(c, b.roles)).toEqual({
			ok: false,
			stage: "before",
			problems: ["create_on_database"],
		});
		expect(await b.privilege("public.audit_events", "UPDATE")).toBe(false);
		await b.admin(
			`REVOKE CREATE ON DATABASE ${b.scratch.database} FROM ${b.runtime}`,
		);
		// B2: statement 4 names the schema, so the decoy cannot take the revoke.
		expect(await applyRuntimeGrants(c, b.roles)).toEqual({
			ok: true,
			statements: 7,
		});
		expect(await b.privilege("public.audit_events", "UPDATE")).toBe(false);
		expect(await b.privilege("public.negotiation_events", "UPDATE")).toBe(
			false,
		);
	} finally {
		await c.end();
		await b.admin(
			`REVOKE CREATE ON DATABASE ${b.scratch.database} FROM ${b.runtime}`,
		);
		await b.admin(`DROP SCHEMA IF EXISTS ${b.owner} CASCADE`);
		await b.applyStatementsAsOwner();
	}
});

test("H: TRIGGER on audit_events", async () => {
	const create = `CREATE TRIGGER w1_trg_${b.hex} BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_append_only_change()`;
	try {
		await b.admin(`GRANT TRIGGER ON audit_events TO ${b.runtime}`);
		// excess_table_privileges: TRIGGER on a public table.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"excess_table_privileges",
		]);
		expect(await b.bypass("runtime", create)).toBe("ok");
		await b.admin(`REVOKE TRIGGER ON audit_events FROM ${b.runtime}`);
		expect(await b.bypass("runtime", create)).toBe("42501");
	} finally {
		await b.admin(`REVOKE TRIGGER ON audit_events FROM ${b.runtime}`);
	}
});

test("I: default privileges granting DELETE on tables to PUBLIC", async () => {
	const table = `w1_new_${b.hex}`;
	const inPublic = `ALTER DEFAULT PRIVILEGES FOR ROLE ${b.owner} IN SCHEMA public`;
	const createAsOwner = async () => {
		const c = await b.scratch.client("owner");
		try {
			await c.query(`CREATE TABLE public.${table} (id int)`);
		} finally {
			await c.end();
		}
	};
	try {
		await b.admin(`${inPublic} GRANT DELETE ON TABLES TO PUBLIC`);
		// unsafe_default_privileges: a public-schema table entry grants DELETE to PUBLIC.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"unsafe_default_privileges",
		]);
		await createAsOwner();
		expect(await b.bypass("runtime", `DELETE FROM ${table}`)).toBe("ok");
		await b.admin(`${inPublic} REVOKE DELETE ON TABLES FROM PUBLIC`);
		await b.admin(`DROP TABLE ${table}`);
		await createAsOwner();
		expect(await b.bypass("runtime", `DELETE FROM ${table}`)).toBe("42501");
		await b.admin(
			`ALTER DEFAULT PRIVILEGES FOR ROLE ${b.owner} GRANT TRUNCATE ON TABLES TO PUBLIC`,
		);
		// The all-schemas entry also lists the owner's own privileges; the owner is not a
		// member role, so only PUBLIC's TRUNCATE counts. (The new table is safe again.)
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"unsafe_default_privileges",
		]);
	} finally {
		await b.admin(`${inPublic} REVOKE DELETE ON TABLES FROM PUBLIC`);
		await b.admin(
			`ALTER DEFAULT PRIVILEGES FOR ROLE ${b.owner} REVOKE TRUNCATE ON TABLES FROM PUBLIC`,
		);
		await b.admin(`DROP TABLE IF EXISTS ${table}`);
	}
});

test("J: member of pg_maintain (PostgreSQL 17 and later)", async (ctx) => {
	const exists = await b.q("select 1 from pg_roles where rolname = $1", [
		"pg_maintain",
	]);
	if (exists.length === 0) {
		ctx.skip("pg_maintain exists only from PostgreSQL 17");
		return;
	}
	const lock = "LOCK TABLE audit_events IN ACCESS EXCLUSIVE MODE";
	try {
		await b.admin(`GRANT pg_maintain TO ${b.runtime}`);
		// member_of_privileged: a listed predefined role. excess_table_privileges: it holds
		// MAINTAIN on the append-only tables (checked because the server has MAINTAIN).
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"member_of_privileged",
			"excess_table_privileges",
		]);
		expect(await b.bypass("runtime", lock)).toBe("ok");
		await b.admin(`REVOKE pg_maintain FROM ${b.runtime}`);
		expect(await b.bypass("runtime", lock)).toBe("42501");
	} finally {
		await b.admin(`REVOKE pg_maintain FROM ${b.runtime}`);
	}
});

test("J: the REPLICATION attribute", async () => {
	try {
		await b.admin(`ALTER ROLE ${b.runtime} REPLICATION`);
		// replication: rolreplication. No bypass shown: it needs a replication connection.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual(["replication"]);
	} finally {
		await b.admin(`ALTER ROLE ${b.runtime} NOREPLICATION`);
	}
});

test("K: an append-only trigger disabled, or in REPLICA state", async () => {
	const update = "UPDATE audit_events SET action = 'x'";
	try {
		await b.admin(
			"ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only",
		);
		// tgenabled 'D' is not 'O' or 'A': three of the four expected triggers are enabled.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
		// Shown as the owner: the runtime role has no UPDATE on audit_events at all.
		expect(await b.bypass("owner", update)).toBe("ok");
		await b.admin(
			"ALTER TABLE audit_events ENABLE REPLICA TRIGGER audit_events_append_only",
		);
		// tgenabled 'R': fires only in replica mode.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
		expect(await b.bypass("owner", update)).toBe("ok");
		await b.admin(
			"ALTER TABLE audit_events ENABLE TRIGGER audit_events_append_only",
		);
		expect(await b.bypass("owner", update)).toBe("23001");
	} finally {
		await b.admin(
			"ALTER TABLE audit_events ENABLE TRIGGER audit_events_append_only",
		);
	}
});

test("M: the grant command refuses before applying for a new problem and applies nothing", async () => {
	const c = await b.scratch.client("owner");
	try {
		await b.admin(`REVOKE INSERT ON audit_events FROM ${b.runtime}`); // marker
		await b.admin(
			`GRANT SET ON PARAMETER session_replication_role TO ${b.runtime}`,
		);
		expect(await applyRuntimeGrants(c, b.roles)).toEqual({
			ok: false,
			stage: "before",
			problems: ["can_set_replication_role"],
		});
		expect(await b.privilege("public.audit_events", "INSERT")).toBe(false);
	} finally {
		await c.end();
		await b.admin(
			`REVOKE SET ON PARAMETER session_replication_role FROM ${b.runtime}`,
		);
		await b.applyStatementsAsOwner();
	}
});
