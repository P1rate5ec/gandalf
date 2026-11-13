import { afterAll, beforeAll, expect, test } from "vitest";
import {
	applyRuntimeGrants,
	checkRuntimeRole,
} from "../../src/db/runtime_role.js";
import {
	type BypassScratch,
	openBypassScratch,
} from "./runtime_role_bypass_support.js";

// Amendment 3 (C3): objects owned by a predefined role, as real-PostgreSQL cases P1 to P3.
// PostgreSQL records no pg_shdepend row for a pinned (predefined) owner, so only a direct
// look at the owner columns (C1) sees them. Each case asserts the checker's list, runs the
// bypass as the runtime role inside a transaction that is always rolled back, then restores
// the owner and the membership and shows the same statement refused. Handing an object to a
// predefined role needs a superuser admin login. The expected lists were also observed on
// PGlite (PostgreSQL 18); that is not this proof, which stays BLOCKED until a server is given.
// The PGlite tests in tests/integration/db/runtime_role_predefined_owner.test.ts prove the
// checker's logic only.

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let b: BypassScratch;

beforeAll(async () => {
	b = await openBypassScratch(ADMIN);
});

afterAll(async () => {
	await b?.close([]);
});

test("P1: the trigger function owned by pg_monitor, runtime a member", async () => {
	const drop = "DROP FUNCTION reject_append_only_change() CASCADE";
	const c = await b.scratch.client("owner");
	try {
		await b.admin(
			"ALTER FUNCTION reject_append_only_change() OWNER TO pg_monitor",
		);
		await b.admin(`GRANT pg_monitor TO ${b.runtime}`);
		// owns_objects (C1): the member role pg_monitor (oid < 16384) owns a routine in
		// public. pg_monitor and the roles it contains are not in the privileged list and
		// hold no table, schema, database or parameter privilege, so nothing else.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual(["owns_objects"]);
		expect(await applyRuntimeGrants(c, b.roles)).toEqual({
			ok: false,
			stage: "before",
			problems: ["owns_objects"],
		});
		// Owner through pg_monitor: CASCADE drops the four append-only triggers.
		expect(await b.bypass("runtime", drop)).toBe("ok");
		await b.admin(
			`ALTER FUNCTION reject_append_only_change() OWNER TO ${b.owner}`,
		);
		await b.admin(`REVOKE pg_monitor FROM ${b.runtime}`);
		expect(await b.bypass("runtime", drop)).toBe("42501");
	} finally {
		await c.end();
		await b.admin(
			`ALTER FUNCTION reject_append_only_change() OWNER TO ${b.owner}`,
		);
		await b.admin(`REVOKE pg_monitor FROM ${b.runtime}`);
	}
});

test("P2: the type actor_type owned by pg_read_all_stats, runtime a member", async () => {
	const drop = "DROP TYPE actor_type CASCADE";
	try {
		await b.admin("ALTER TYPE actor_type OWNER TO pg_read_all_stats");
		await b.admin(`GRANT pg_read_all_stats TO ${b.runtime}`);
		// owns_objects (C1): the member role pg_read_all_stats (oid < 16384) owns a type in
		// public; it is not a privileged role and holds no other privilege here.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual(["owns_objects"]);
		// CASCADE drops audit_events.actor_type with the type.
		expect(await b.bypass("runtime", drop)).toBe("ok");
		await b.admin(`ALTER TYPE actor_type OWNER TO ${b.owner}`);
		await b.admin(`REVOKE pg_read_all_stats FROM ${b.runtime}`);
		expect(await b.bypass("runtime", drop)).toBe("42501");
	} finally {
		await b.admin(`ALTER TYPE actor_type OWNER TO ${b.owner}`);
		await b.admin(`REVOKE pg_read_all_stats FROM ${b.runtime}`);
	}
});

test("P3: control: a member of pg_monitor that owns nothing has no problems", async () => {
	try {
		await b.admin(`GRANT pg_monitor TO ${b.runtime}`);
		// Predefined roles own nothing by default and pg_monitor is not privileged.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([]);
	} finally {
		await b.admin(`REVOKE pg_monitor FROM ${b.runtime}`);
	}
});
