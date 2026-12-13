import { afterAll, beforeAll, expect, test } from "vitest";
import { checkRuntimeRole } from "../../src/db/runtime_role.js";
import {
	type BypassScratch,
	openBypassScratch,
} from "./runtime_role_bypass_support.js";

// Amendment 2 (B7): the review's configurations A to F as real-PostgreSQL cases. Each
// asserts the checker's list, runs the bypass the review names as the runtime role (inside
// a transaction that is always rolled back), then removes the configuration and shows the
// same statement refused. Every expected list is derived from PostgreSQL's rules in a
// comment. They were also observed on PGlite (PostgreSQL 18) with a role layout that
// mirrors support.ts (a NOLOGIN owner role owns the database and migrates); that is not
// this proof, which stays BLOCKED until a server is given. The PGlite tests in
// tests/integration/db/runtime_role_bypass.test.ts prove the checker's logic only.
//
// Limits of the harness: the session user is the admin login (a superuser), so a bypass
// through `SET ROLE` to a non-inherited membership proves nothing and is not shown (A without
// inheritance, F); and `WITH INHERIT FALSE` does not parse on PostgreSQL 15, so
// non-inheritance is set with `ALTER ROLE ... NOINHERIT` before the grant, kept while the
// check runs, and restored in `finally`.

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let b: BypassScratch;

beforeAll(async () => {
	b = await openBypassScratch(ADMIN);
});

afterAll(async () => {
	await b?.close([`w1_third_${b.hex}`, `w1_creator_${b.hex}`]);
});

const DROP_TRIGGER = "DROP TRIGGER audit_events_append_only ON audit_events";

test("A: member of a third role that owns audit_events, with inheritance", async () => {
	const third = `w1_third_${b.hex}`;
	try {
		await b.admin(`CREATE ROLE ${third} NOLOGIN`);
		await b.admin(`ALTER TABLE audit_events OWNER TO ${third}`);
		await b.admin(`GRANT ${third} TO ${b.runtime}`);
		// owns_objects: the member role `third` owns audit_events (and its identity
		// sequence) in this database and is not the owner role. excess_table_privileges:
		// as table owner, `third` holds DELETE, TRUNCATE, TRIGGER and REFERENCES on it.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"owns_objects",
			"excess_table_privileges",
		]);
		// Inherited ownership: drop the trigger, then delete the audit trail.
		expect(
			await b.bypass("runtime", DROP_TRIGGER, "DELETE FROM audit_events"),
		).toBe("ok");
		await b.admin(`ALTER TABLE audit_events OWNER TO ${b.owner}`);
		await b.admin(`REVOKE ${third} FROM ${b.runtime}`);
		expect(await b.bypass("runtime", DROP_TRIGGER)).toBe("42501");
	} finally {
		await b.admin(`ALTER TABLE audit_events OWNER TO ${b.owner}`);
		await b.dropRole(third);
		await b.applyStatementsAsOwner();
	}
});

test("A: member of a third role that owns audit_events, without inheritance", async () => {
	const third = `w1_third_${b.hex}`;
	try {
		await b.admin(`CREATE ROLE ${third} NOLOGIN`);
		await b.admin(`ALTER TABLE audit_events OWNER TO ${third}`);
		await b.admin(`ALTER ROLE ${b.runtime} NOINHERIT`);
		await b.admin(`GRANT ${third} TO ${b.runtime}`);
		// pg_has_role(..., 'MEMBER') holds without inheritance; B1 checks the member role's
		// own ownership and privileges, so the list is the same as with inheritance.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"owns_objects",
			"excess_table_privileges",
		]);
	} finally {
		await b.admin(`ALTER ROLE ${b.runtime} INHERIT`);
		await b.admin(`ALTER TABLE audit_events OWNER TO ${b.owner}`);
		await b.dropRole(third);
		await b.applyStatementsAsOwner();
	}
});

test("B: the runtime role owns the trigger function", async () => {
	const drop = "DROP FUNCTION reject_append_only_change() CASCADE";
	try {
		await b.admin(
			`ALTER FUNCTION reject_append_only_change() OWNER TO ${b.runtime}`,
		);
		// owns_objects: the runtime role (a member role) owns a function here. Nothing else.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual(["owns_objects"]);
		// CASCADE drops the dependent triggers without a check on the tables' owner.
		expect(await b.bypass("runtime", drop)).toBe("ok");
		await b.admin(
			`ALTER FUNCTION reject_append_only_change() OWNER TO ${b.owner}`,
		);
		expect(await b.bypass("runtime", drop)).toBe("42501");
	} finally {
		await b.admin(
			`ALTER FUNCTION reject_append_only_change() OWNER TO ${b.owner}`,
		);
	}
});

test("C: the runtime role owns the type actor_type", async () => {
	const drop = "DROP TYPE actor_type CASCADE";
	try {
		await b.admin(`ALTER TYPE actor_type OWNER TO ${b.runtime}`);
		// owns_objects: the runtime role owns the enum type (and its array type).
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual(["owns_objects"]);
		// CASCADE drops audit_events.actor_type with the type.
		expect(await b.bypass("runtime", drop)).toBe("ok");
		await b.admin(`ALTER TYPE actor_type OWNER TO ${b.owner}`);
		expect(await b.bypass("runtime", drop)).toBe("42501");
	} finally {
		await b.admin(`ALTER TYPE actor_type OWNER TO ${b.owner}`);
	}
});

test("D: DELETE, TRUNCATE to PUBLIC; SET on session_replication_role", async () => {
	const replica = "SET LOCAL session_replication_role = replica";
	try {
		await b.admin("GRANT DELETE, TRUNCATE ON audit_events TO PUBLIC");
		// excess_table_privileges: the runtime role holds DELETE and TRUNCATE via PUBLIC.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"excess_table_privileges",
		]);
		await b.admin("REVOKE DELETE, TRUNCATE ON audit_events FROM PUBLIC");
		await b.admin(
			`GRANT SET ON PARAMETER session_replication_role TO ${b.runtime}`,
		);
		// can_set_replication_role: has_parameter_privilege(runtime, ..., 'SET').
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"can_set_replication_role",
		]);
		await b.admin("GRANT DELETE, TRUNCATE ON audit_events TO PUBLIC");
		// Task 3b Part B (was "ok"): after 0005 the triggers are ENABLE ALWAYS (tgenabled 'A').
		// PostgreSQL fires an ALWAYS trigger whatever session_replication_role is (ALTER
		// TABLE: "fire regardless of the current replication role"), so SET LOCAL succeeds
		// (the SET privilege is granted), the DELETE passes the privilege check (PUBLIC) and
		// the row trigger raises restrict_violation: SQLSTATE 23001.
		expect(await b.bypass("runtime", replica, "DELETE FROM audit_events")).toBe(
			"23001",
		);
		await b.admin("REVOKE DELETE, TRUNCATE ON audit_events FROM PUBLIC");
		await b.admin(
			`REVOKE SET ON PARAMETER session_replication_role FROM ${b.runtime}`,
		);
		expect(await b.bypass("runtime", replica)).toBe("42501");
	} finally {
		await b.admin("REVOKE DELETE, TRUNCATE ON audit_events FROM PUBLIC");
		await b.admin(
			`REVOKE SET ON PARAMETER session_replication_role FROM ${b.runtime}`,
		);
	}
});

test("E: member of pg_write_all_data", async () => {
	try {
		await b.admin(`GRANT pg_write_all_data TO ${b.runtime}`);
		// member_of_privileged: a listed predefined role. excess_table_privileges: it holds
		// UPDATE and DELETE on every table, the append-only ones included. reads_phone_secrets:
		// the phone tables among them (review M1, 2026-12-13). reads_owner_records: the owner's
		// records too (review F-2, D-161). deletes_office_records: DELETE on the office's five tables,
		// which a public role may not hold (D-162).
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"member_of_privileged",
			"excess_table_privileges",
			"reads_phone_secrets",
			"reads_owner_records",
			"deletes_office_records",
		]);
		// The DELETE privilege is real: only the trigger stops it (23001, not 42501).
		expect(await b.bypass("runtime", "DELETE FROM audit_events")).toBe("23001");
		await b.admin(`REVOKE pg_write_all_data FROM ${b.runtime}`);
		expect(await b.bypass("runtime", "DELETE FROM audit_events")).toBe("42501");
	} finally {
		await b.admin(`REVOKE pg_write_all_data FROM ${b.runtime}`);
	}
});

test("F: CREATE on public held by a role the runtime role does not inherit", async () => {
	const creator = `w1_creator_${b.hex}`;
	try {
		await b.admin(`CREATE ROLE ${creator} NOLOGIN`);
		await b.admin(`GRANT CREATE ON SCHEMA public TO ${creator}`);
		await b.admin(`ALTER ROLE ${b.runtime} NOINHERIT`);
		await b.admin(`GRANT ${creator} TO ${b.runtime}`);
		// create_on_public: has_schema_privilege(creator, 'public', 'CREATE'), a member role.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual(["create_on_public"]);
	} finally {
		await b.admin(`ALTER ROLE ${b.runtime} INHERIT`);
		await b.dropRole(creator);
	}
});
