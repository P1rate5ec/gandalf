// F-02, Task 1 (the security proof): the public role may write only the delivery worker's row of
// process_heartbeats; the office role writes the clock's. One scratch database per kind of role;
// the grants are the ones `pnpm db:grant-runtime` gives. PGlite's owner is a superuser and
// bypasses row security, so only a real server proves this.
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import type { Database } from "../../src/db/client.js";
import {
	applyRuntimeGrants,
	type RuntimeKind,
} from "../../src/db/runtime_role.js";
import { createScratchPg, type ScratchPg, sqlState } from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

type Conn = { db: Database };
interface World {
	scratch: ScratchPg;
	/** As the role under test. */
	role: Conn;
	owner: Conn;
}
async function world(kind: RuntimeKind): Promise<World> {
	const scratch = await createScratchPg(ADMIN);
	try {
		const c = await scratch.client("owner");
		try {
			expect(
				await applyRuntimeGrants(
					c,
					{
						runtime_role: scratch.runtime_role,
						owner_role: scratch.owner_role,
					},
					kind,
				),
			).toEqual({ ok: true, statements: 10 });
		} finally {
			await c.end();
		}
		return {
			scratch,
			role: scratch.connect("runtime", 1),
			owner: scratch.connect("owner", 1),
		};
	} catch (error) {
		await scratch.drop();
		throw error;
	}
}

let pub: World;
let office: World;
beforeAll(async () => {
	pub = await world("public");
	office = await world("office");
});
afterAll(async () => {
	await pub?.scratch.drop();
	await office?.scratch.drop();
});
beforeEach(async () => {
	for (const w of [pub, office])
		await w.owner.db.execute("delete from process_heartbeats");
});

const CLOCK =
	"insert into process_heartbeats (name, updated_at) values ('follow_up_clock', now())";
const WORKER =
	"insert into process_heartbeats (name, state, updated_at) values ('delivery_worker', 'off', now())";
const ON_CONFLICT =
	" on conflict (name) do update set updated_at = excluded.updated_at";
const all = async (w: World) =>
	(
		await w.owner.db.execute(
			"select name, state, last_ok_at, last_error_kind from process_heartbeats order by name",
		)
	).rows;

// Catches: no row security, a rule on the table alone, a policy without WITH CHECK.
test("the public role writes the worker's row and no other", async () => {
	expect(await sqlState(pub.role, WORKER)).toBe("ok");
	expect(await sqlState(pub.role, WORKER + ON_CONFLICT)).toBe("ok");
	expect(
		await sqlState(
			pub.role,
			"update process_heartbeats set state = 'on' where name = 'delivery_worker'",
		),
	).toBe("ok");
	expect(await sqlState(pub.role, CLOCK)).toBe("42501");
	expect(await sqlState(pub.role, CLOCK + ON_CONFLICT)).toBe("42501");
	expect(await all(pub)).toEqual([
		{
			name: "delivery_worker",
			state: "on",
			last_ok_at: null,
			last_error_kind: null,
		},
	]);
});

// Review Focus 3. Catches: an update policy with USING and no WITH CHECK (the worker's row becomes
// a clock's that never ran), by a plain update and by the upsert's own SET.
test("the public role cannot rename the worker's row into the clock's", async () => {
	expect(await sqlState(pub.role, WORKER)).toBe("ok");
	for (const statement of [
		"update process_heartbeats set name = 'follow_up_clock', state = null where name = 'delivery_worker'",
		`${WORKER} on conflict (name) do update set name = 'follow_up_clock', state = null, last_ok_at = now()`,
		"with w as (update process_heartbeats set name = 'follow_up_clock', state = null returning 1) select * from w",
	])
		expect(await sqlState(pub.role, statement), statement).toBe("42501");
	expect(await all(pub)).toMatchObject([
		{ name: "delivery_worker", state: "off" },
	]);
});

// Review Focus 3, the other way. Catches: an update policy with WITH CHECK and no USING (the
// clock's row is renamed to the worker's, whose name passes the check, or is refreshed).
test("the public role cannot change, refresh, rename or delete the clock's row", async () => {
	await pub.owner.db.execute(
		"insert into process_heartbeats (name, last_error_kind, updated_at) values ('follow_up_clock', 'database', '2030-01-07T15:00:00Z')",
	);
	const before = await all(pub);
	// These raise nothing and change nothing: the row is not theirs to update, so read the row.
	for (const set of [
		"last_ok_at = now(), last_error_kind = null",
		"updated_at = now()",
		"name = 'delivery_worker', state = 'off'",
	])
		expect(
			(
				await pub.role.db.execute(
					`update process_heartbeats set ${set} where name = 'follow_up_clock' returning name`,
				)
			).rows,
			set,
		).toEqual([]);
	// And these are refused outright.
	for (const statement of [
		CLOCK + ON_CONFLICT,
		`${WORKER.replace("'delivery_worker', 'off'", "'follow_up_clock', null")} on conflict (name) do update set name = 'delivery_worker', state = 'off'`,
		"merge into process_heartbeats h using (select 1) s on h.name = 'follow_up_clock' when matched then update set last_ok_at = now()",
		"delete from process_heartbeats",
		"truncate process_heartbeats",
		"alter table process_heartbeats disable row level security",
		"drop policy heartbeats_update on process_heartbeats",
		"create policy mine on process_heartbeats for update using (true)",
	])
		expect(await sqlState(pub.role, statement), statement).toBe("42501");
	expect(await all(pub)).toEqual(before);
	expect(await sqlState(pub.role, "select 1 from process_heartbeats")).toBe(
		"ok",
	);
});

// Catches: a rule that asks something a role can set for itself (a setting, a search_path decoy).
test("a setting or a table of its own does not make a session the office", async () => {
	const c = await pub.scratch.client("runtime");
	const refused = (text: string) =>
		c.query(text).then(
			() => "ok",
			(error: { code?: string }) => error.code,
		);
	try {
		// A temporary table is first on the search path; the runtime role owns it.
		const temp = await refused("create temp table follow_up_switches (x int)");
		expect(["ok", "42501"]).toContain(temp);
		expect(await refused("set search_path = pg_temp, public")).toBe("ok");
		expect(await refused(CLOCK)).toBe("42501");
		expect(await refused("set row_security = off")).toBe("ok");
		expect(await refused(CLOCK)).toBe("42501");
	} finally {
		await c.end();
	}
	expect(await all(pub)).toEqual([]);
});

// The rule's pivot on a real server: if this ever changes, the rule above means something else.
test("only the office may write the switches", async () => {
	const statement = "update follow_up_switches set enabled = enabled";
	expect(await sqlState(pub.role, statement)).toBe("42501");
	expect(await sqlState(office.role, statement)).toBe("ok");
});

// Catches: a rule that fails closed for everyone, so that the clock can never start.
test("the office role writes the clock's row, the worker's too, and deletes neither", async () => {
	expect(await sqlState(office.role, CLOCK)).toBe("ok");
	expect(await sqlState(office.role, CLOCK + ON_CONFLICT)).toBe("ok");
	expect(
		await sqlState(
			office.role,
			"update process_heartbeats set last_ok_at = now() where name = 'follow_up_clock'",
		),
	).toBe("ok");
	expect(await sqlState(office.role, WORKER)).toBe("ok");
	expect(await sqlState(office.role, "delete from process_heartbeats")).toBe(
		"42501",
	);
	expect(
		await sqlState(
			office.role,
			"alter table process_heartbeats disable row level security",
		),
	).toBe("42501");
	expect(await all(office)).toMatchObject([
		{ name: "delivery_worker", state: "off" },
		{ name: "follow_up_clock", last_ok_at: expect.anything() },
	]);
});

// A role with neither grant (dropped to the public grants after being the office's) loses the row.
test("a role that stops being the office's loses the clock's row", async () => {
	const c = await office.scratch.client("owner");
	const roles = {
		runtime_role: office.scratch.runtime_role,
		owner_role: office.scratch.owner_role,
	};
	try {
		expect(await sqlState(office.role, CLOCK)).toBe("ok");
		await applyRuntimeGrants(c, roles, "public");
		expect(await sqlState(office.role, CLOCK + ON_CONFLICT)).toBe("42501");
		expect(await sqlState(office.role, WORKER)).toBe("ok");
	} finally {
		await applyRuntimeGrants(c, roles, "office");
		await c.end();
	}
});

// Fix round 1, F3: the pages run on the office role and need the evidence of a real send. It may read
// the ledger's attempts and may not write one away. Catches: a fix that reads what its role cannot
// (the pages would say "not known" for ever), or a grant widened to make it read.
test("the office role reads whether something was attempted, and deletes no attempt", async () => {
	const read =
		"select 1 from carrier_deliveries where attempts > 0 and updated_at > now() - interval '10 minutes'";
	expect(await sqlState(office.role, read)).toBe("ok");
	expect(await sqlState(office.role, "truncate carrier_deliveries")).toBe(
		"42501",
	);
});
