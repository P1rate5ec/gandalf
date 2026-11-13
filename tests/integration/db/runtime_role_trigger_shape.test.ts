import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { checkRuntimeRole } from "../../../src/db/runtime_role.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

// Task 3b fix round 1 (review Minor 1): an append-only trigger that is ALWAYS on the right
// function still protects nothing if it has a WHEN condition or the wrong events or timing.
// The checker must report it (append_only_triggers_not_enabled) unless each expected trigger
// has tgqual IS NULL and the tgtype migration 0001 creates: 27 for the row triggers (ROW 1 +
// BEFORE 2 + DELETE 8 + UPDATE 16) and 34 for the _no_truncate triggers (BEFORE 2 +
// TRUNCATE 32, for each statement), both observed on PGlite after 0005.
//
// A sibling of runtime_role_bypass.test.ts (398 lines), with the same set-up: PGlite proves
// the checker's logic only; the PostgreSQL cases are in
// tests/postgres/runtime_role_trigger_shape.pgtest.ts. The session user is the superuser
// `postgres`, which owns every migrated object, so it stands in for the table owner (only an
// owner can re-create a trigger; this is the operator's warning, not a runtime-role bypass).
// Every test has its own fresh database, so nothing needs restoring.

const RUNTIME = "w1_rt";
const OWNER = "w1_ow";
const roles = { runtime_role: RUNTIME, owner_role: OWNER };

let t: TestDatabase;
let pg: PGlite;

const q = async (statement: string, params: unknown[] = []) =>
	(await pg.query<Record<string, unknown>>(statement, params)).rows;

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

/** "<tgenabled>:<right function>:<tgqual is null>:<tgtype>" for one trigger in public. */
async function shape(name: string): Promise<string> {
	const rows = await q(
		`select t.tgenabled as s,
		        t.tgfoid = 'public.reject_append_only_change()'::regprocedure as f,
		        t.tgqual is null as w, t.tgtype as y
		 from pg_trigger t join pg_class c on c.oid = t.tgrelid
		 where c.relnamespace = 'public'::regnamespace and t.tgname = $1`,
		[name],
	);
	if (rows.length !== 1)
		throw new Error(`trigger ${name}: ${rows.length} rows`);
	const r = rows[0] ?? {};
	return `${String(r.s)}:${String(r.f)}:${String(r.w)}:${String(r.y)}`;
}

/** How many columns the trigger is limited to (pg_trigger.tgattr; 0 = every column). */
async function columnCount(name: string): Promise<unknown> {
	const rows = await q(
		`select pg_catalog.cardinality(t.tgattr::pg_catalog.int2[]) as n
		 from pg_trigger t join pg_class c on c.oid = t.tgrelid
		 where c.relnamespace = 'public'::regnamespace and t.tgname = $1`,
		[name],
	);
	if (rows.length !== 1)
		throw new Error(`trigger ${name}: ${rows.length} rows`);
	return rows[0]?.n;
}

async function seedAuditRow(): Promise<void> {
	await q(
		"insert into audit_events (actor_type, action) values ('system', 'w3b_seed')",
	);
}

beforeEach(async () => {
	t = await createTestDatabase();
	const client = (t.db as unknown as { $client?: PGlite }).$client;
	if (client === undefined) throw new Error("test database exposes no $client");
	pg = client;
	await q(`CREATE ROLE ${RUNTIME} NOLOGIN`);
	await q(`CREATE ROLE ${OWNER} NOLOGIN`);
});

afterEach(async () => {
	await t.close();
});

describe("checkRuntimeRole and the shape of the append-only triggers (PGlite)", () => {
	test("control: after migration the four triggers have no WHEN and tgtype 27 or 34", async () => {
		expect(await shape("audit_events_append_only")).toBe("A:true:true:27");
		expect(await shape("negotiation_events_append_only")).toBe(
			"A:true:true:27",
		);
		expect(await shape("audit_events_no_truncate")).toBe("A:true:true:34");
		expect(await shape("negotiation_events_no_truncate")).toBe(
			"A:true:true:34",
		);
		// Fix round 2: no trigger is limited to some columns (empty tgattr).
		for (const name of [
			"audit_events_append_only",
			"audit_events_no_truncate",
			"negotiation_events_append_only",
			"negotiation_events_no_truncate",
		])
			expect(await columnCount(name), name).toBe(0);
	});

	test("a trigger limited to some columns is reported", async () => {
		await seedAuditRow();
		await q(
			`CREATE OR REPLACE TRIGGER "audit_events_append_only"
			 BEFORE UPDATE OF entity_id OR DELETE ON public.audit_events
			 FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_change()`,
		);
		await q(
			"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only",
		);
		// ALWAYS, right function, no WHEN, tgtype still 27: only the column list differs.
		expect(await shape("audit_events_append_only")).toBe("A:true:true:27");
		expect(await columnCount("audit_events_append_only")).toBe(1);
		// The harm: an UPDATE of any other column goes through (shown as the owner).
		expect(await sqlState(["UPDATE audit_events SET action = 'b'"])).toBe("ok");
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
	});

	test("a trigger with a WHEN condition is reported even when it is ALWAYS on the right function", async () => {
		await seedAuditRow();
		await q(
			`CREATE OR REPLACE TRIGGER "audit_events_append_only"
			 BEFORE UPDATE OR DELETE ON "audit_events"
			 FOR EACH ROW WHEN (false) EXECUTE FUNCTION public.reject_append_only_change()`,
		);
		await q(
			"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only",
		);
		// ALWAYS, right function, right events: only the WHEN condition differs.
		expect(await shape("audit_events_append_only")).toBe("A:true:false:27");
		// The bypass is real: as the owner, an update of an audit row goes through.
		expect(await sqlState(["UPDATE audit_events SET action = 'x'"])).toBe("ok");
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
	});

	test("a trigger with the wrong events is reported", async () => {
		await seedAuditRow();
		await q(
			`CREATE OR REPLACE TRIGGER "audit_events_append_only"
			 AFTER INSERT ON "audit_events"
			 FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_change()`,
		);
		await q(
			"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only",
		);
		// ALWAYS, right function, no WHEN: tgtype 5 (ROW 1 + INSERT 4, AFTER) instead of 27.
		expect(await shape("audit_events_append_only")).toBe("A:true:true:5");
		expect(await sqlState(["DELETE FROM audit_events"])).toBe("ok");
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
	});

	test("a _no_truncate trigger changed to another event is reported", async () => {
		await seedAuditRow();
		await q(
			`CREATE OR REPLACE TRIGGER "audit_events_no_truncate"
			 BEFORE INSERT ON "audit_events"
			 FOR EACH STATEMENT EXECUTE FUNCTION public.reject_append_only_change()`,
		);
		await q(
			"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_no_truncate",
		);
		// tgtype 6 (BEFORE 2 + INSERT 4, for each statement) instead of 34.
		expect(await shape("audit_events_no_truncate")).toBe("A:true:true:6");
		expect(await sqlState(["TRUNCATE audit_events"])).toBe("ok");
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
	});
});
