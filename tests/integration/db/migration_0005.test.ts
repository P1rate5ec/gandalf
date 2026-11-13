import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MIGRATIONS_FOLDER } from "../../../src/db/client.js";
import { auditEvents, calls } from "../../../src/db/schema.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

// A sibling of constraints.test.ts (which would pass about 400 lines with these cases).

let t: TestDatabase;
beforeAll(async () => {
	t = await createTestDatabase();
});
afterAll(async () => {
	await t.close();
});

/** Drizzle wraps driver errors; the Postgres message is in the cause chain. */
async function rejection(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		const parts: string[] = [];
		let current: unknown = error;
		while (current instanceof Error) {
			parts.push(current.message);
			current = current.cause;
		}
		return parts.join(" | ");
	}
	throw new Error("expected the statement to be rejected");
}

// Task 3b Part B: migration 0005 makes the four append-only triggers ENABLE ALWAYS (so they
// fire whatever session_replication_role is) and adds the call-cap indexes.
describe("migration 0005: append-only triggers always on, call-cap indexes", () => {
	test("is journaled as 0005_call_cap_index_and_always_triggers", () => {
		const journal = JSON.parse(
			readFileSync(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"),
		) as { entries: { idx: number; tag: string }[] };
		expect(journal.entries.map((e) => e.tag)).toContain(
			"0005_call_cap_index_and_always_triggers",
		);
		expect(
			existsSync(
				join(MIGRATIONS_FOLDER, "0005_call_cap_index_and_always_triggers.sql"),
			),
		).toBe(true);
	});

	test("after migration all four append-only triggers have tgenabled 'A' and run reject_append_only_change", async () => {
		const res = await t.db.execute(
			sql`select c.relname as rel, t.tgname as trg, t.tgenabled as state,
				t.tgfoid = 'public.reject_append_only_change()'::pg_catalog.regprocedure as fn
				from pg_catalog.pg_trigger t
				join pg_catalog.pg_class c on c.oid = t.tgrelid
				join pg_catalog.pg_namespace n on n.oid = c.relnamespace
				where n.nspname = 'public' and not t.tgisinternal
				  and c.relname in ('audit_events', 'negotiation_events')
				order by c.relname, t.tgname`,
		);
		expect(res.rows).toEqual([
			{
				rel: "audit_events",
				trg: "audit_events_append_only",
				state: "A",
				fn: true,
			},
			{
				rel: "audit_events",
				trg: "audit_events_no_truncate",
				state: "A",
				fn: true,
			},
			{
				rel: "negotiation_events",
				trg: "negotiation_events_append_only",
				state: "A",
				fn: true,
			},
			{
				rel: "negotiation_events",
				trg: "negotiation_events_no_truncate",
				state: "A",
				fn: true,
			},
		]);
	});

	test("the append-only triggers still refuse under session_replication_role = replica", async () => {
		const [row] = await t.db
			.insert(auditEvents)
			.values({ actorType: "system", action: "w3b.replica" })
			.returning({ id: auditEvents.id });
		const id = row?.id;
		await t.db.execute(sql`set session_replication_role = replica`);
		try {
			// In replica mode only ALWAYS (and REPLICA) triggers fire; an origin ('O') trigger
			// would let all three statements through.
			expect(
				await rejection(
					t.db.execute(
						sql`update audit_events set action = 'x' where id = ${id}`,
					),
				),
			).toMatch(/append-only/i);
			expect(
				await rejection(
					t.db.execute(sql`delete from audit_events where id = ${id}`),
				),
			).toMatch(/append-only/i);
			expect(
				await rejection(t.db.execute(sql`truncate table negotiation_events`)),
			).toMatch(/append-only/i);
		} finally {
			await t.db.execute(sql`reset session_replication_role`);
		}
	});

	test("the call-cap indexes exist on calls (started_at) and calls (from_e164, started_at)", async () => {
		const res = await t.db.execute(
			sql`select indexname as name, indexdef as def from pg_catalog.pg_indexes
				where schemaname = 'public' and tablename = 'calls'
				  and indexname in ('calls_started_at_idx', 'calls_from_e164_started_at_idx')
				order by indexname`,
		);
		expect(res.rows.map((r) => String(r.name))).toEqual([
			"calls_from_e164_started_at_idx",
			"calls_started_at_idx",
		]);
		// pg_get_indexdef form: plain (non-unique, non-partial) btree on exactly these columns.
		const defs = res.rows.map((r) => String(r.def));
		expect(defs[0]).toMatch(
			/^CREATE INDEX calls_from_e164_started_at_idx ON public\.calls USING btree \(from_e164, started_at\)$/,
		);
		expect(defs[1]).toMatch(
			/^CREATE INDEX calls_started_at_idx ON public\.calls USING btree \(started_at\)$/,
		);
	});

	test("the call-cap indexes are declared in src/db/schema.ts (so the snapshot tracks them)", () => {
		const names = getTableConfig(calls).indexes.map((i) => i.config.name);
		expect(names).toContain("calls_started_at_idx");
		expect(names).toContain("calls_from_e164_started_at_idx");
	});
});
