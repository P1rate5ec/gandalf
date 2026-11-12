import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	createDatabase,
	type DatabaseHandle,
	migrate,
} from "../../../src/db/client.js";
import { appointments, auditEvents, contacts } from "../../../src/db/schema.js";
import {
	createMigratedMemoryDatabase,
	hashMigrationFiles,
} from "../../../src/db/template.js";

let a: DatabaseHandle;
let b: DatabaseHandle;
let scratch: DatabaseHandle;
beforeAll(async () => {
	a = await createMigratedMemoryDatabase();
	b = await createMigratedMemoryDatabase();
	scratch = await createDatabase({});
	await migrate(scratch.db);
});
afterAll(async () => {
	await Promise.all([a.close(), b.close(), scratch.close()]);
});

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

describe("migrated template clones", () => {
	test("two clones are isolated", async () => {
		await a.db.insert(contacts).values({ fullName: "Only In A" });
		const inA = await a.db.select().from(contacts);
		const inB = await b.db.select().from(contacts);
		expect(inA.map((c) => c.fullName)).toContain("Only In A");
		expect(inB).toHaveLength(0);
	});

	test("the exclusion constraint works in a clone", async () => {
		const [c] = await a.db
			.insert(contacts)
			.values({ fullName: "Booker" })
			.returning({ id: contacts.id });
		if (!c) throw new Error("insert failed");
		const book = (start: string, end: string) =>
			a.db.insert(appointments).values({
				contactId: c.id,
				resourceId: "r-template",
				startsAt: new Date(`2030-01-10T${start}:00Z`),
				endsAt: new Date(`2030-01-10T${end}:00Z`),
				status: "booked",
			});
		await book("10:00", "11:00");
		expect(await rejection(book("10:30", "11:30"))).toMatch(
			/appointments_no_overlap|conflicting key|exclusion/i,
		);
	});

	test("the audit append-only trigger works in a clone", async () => {
		const [row] = await a.db
			.insert(auditEvents)
			.values({ actorType: "system", action: "test.action" })
			.returning({ id: auditEvents.id });
		expect(
			await rejection(
				a.db.execute(
					sql`update audit_events set action = 'x' where id = ${row?.id}`,
				),
			),
		).toMatch(/append-only/i);
	});

	test("a clone has the same tables and columns as a from-scratch database", async () => {
		const columns = (h: DatabaseHandle) =>
			h.db.execute(sql`
				select table_name, column_name, data_type, is_nullable, column_default
				from information_schema.columns
				where table_schema = 'public'
				order by table_name, ordinal_position`);
		const [fromClone, fromScratch] = await Promise.all([
			columns(b),
			columns(scratch),
		]);
		expect(fromScratch.rows.length).toBeGreaterThan(0);
		expect(fromClone.rows).toEqual(fromScratch.rows);
	});

	test("btree_gist is available in a clone", async () => {
		const result = await b.db.execute(
			sql`select extname from pg_extension where extname = 'btree_gist'`,
		);
		expect(result.rows).toHaveLength(1);
	});
});

describe("hashMigrationFiles", () => {
	const base = [
		{ path: "0000_init.sql", content: "create table a();" },
		{ path: "meta/_journal.json", content: "{}" },
	];

	test("is stable and independent of input order", () => {
		expect(hashMigrationFiles(base)).toBe(
			hashMigrationFiles([...base].reverse()),
		);
	});

	test("changes when content, name or file set changes", () => {
		const original = hashMigrationFiles(base);
		expect(
			hashMigrationFiles([
				{ path: "0000_init.sql", content: "create table b();" },
				base[1] as (typeof base)[number],
			]),
		).not.toBe(original);
		expect(
			hashMigrationFiles([
				{ path: "0001_init.sql", content: "create table a();" },
				base[1] as (typeof base)[number],
			]),
		).not.toBe(original);
		expect(
			hashMigrationFiles([...base, { path: "0001_x.sql", content: "" }]),
		).not.toBe(original);
	});
});
