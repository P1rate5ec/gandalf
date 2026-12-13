// FL-227 (D-162): the office role (`pnpm admin`, `pnpm clock`, `pnpm deliver --approve`) deletes rows
// of exactly five tables: the admin's Read now (busy times and invoices replaced, old drafts and
// invoices purged), Turn off and Disconnect (what was read is forgotten), and the style page (reset,
// and the trimming that every learned observation runs). Each is run here as the office role on a
// real server, with the grants `pnpm db:grant-runtime --office` gives; DELETE anywhere else is still
// refused, and the public role gets no DELETE at all.
import { sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import {
	APPEND_ONLY_TABLES,
	applyRuntimeGrants,
	checkRuntimeRole,
	OFFICE_DELETE_TABLES,
	type RuntimeKind,
	STATEMENT_COUNT,
} from "../../src/db/runtime_role.js";
import {
	connectionBusy,
	connectionDrafts,
	connectionInvoices,
	connectionSeen,
	writingStyleObservations,
	writingStyleSettings,
} from "../../src/db/schema.js";
import { disconnectConnection } from "../../src/services/connections/disconnect.js";
import {
	purgeOldConnectionRecords,
	setUses,
	switchConnection,
} from "../../src/services/connections/records.js";
import { syncConnection } from "../../src/services/connections/sync.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import {
	addStyleSample,
	resetStyle,
	setStyleEnabled,
} from "../../src/services/owner/style.js";
import { learnFromApproved } from "../../src/services/owner/style_learn.js";
import {
	connectNow,
	type FakeWorld,
	fakeWorld,
} from "../integration/connections/support.js";
import { SCHEDULING_CONFIG, START } from "../integration/services/support.js";
import {
	createScratchPg,
	pgServiceDeps,
	type ScratchPg,
	sqlState,
} from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const CONFIG = {
	...SCHEDULING_CONFIG,
	business: { name: "Birchline Builders" },
};

interface World {
	scratch: ScratchPg;
	/** As the role under test. */
	deps: ServiceDeps;
	/** As the owner of the tables (`pnpm connect` runs as the owner role). */
	owner: ServiceDeps;
	runtime: { db: ServiceDeps["db"] };
}

async function world(kind: RuntimeKind): Promise<World> {
	const scratch = await createScratchPg(ADMIN);
	try {
		const c = await scratch.client("owner");
		try {
			const granted = await applyRuntimeGrants(
				c,
				{ runtime_role: scratch.runtime_role, owner_role: scratch.owner_role },
				kind,
			);
			expect(granted).toEqual({ ok: true, statements: STATEMENT_COUNT });
		} finally {
			await c.end();
		}
		const deps = (as: "owner" | "runtime") => ({
			...pgServiceDeps(scratch.connect(as, 2).db, CONFIG),
			ids: new RandomIdGenerator(),
		});
		const runtime = deps("runtime");
		return { scratch, deps: runtime, owner: deps("owner"), runtime };
	} catch (error) {
		await scratch.drop();
		throw error;
	}
}

/** Rows in a table, read by the owner of the tables. */
const count = async (deps: ServiceDeps, table: PgTable) =>
	(await deps.db.select({ n: sql<number>`count(*)::int` }).from(table))[0]?.n;

describe("the office role", () => {
	let w: World;
	let fake: FakeWorld;
	beforeAll(async () => {
		w = await world("office");
		fake = fakeWorld();
	});
	afterAll(async () => {
		await w?.scratch.drop();
	});

	test("Read now replaces busy times and invoices, and purges old drafts and invoices", async () => {
		await connectNow(w.owner, fake, "calendar", ["busy_times"]);
		await connectNow(w.owner, fake, "quickbooks", ["read_invoices"]);
		expect((await switchConnection(w.deps, "calendar", true)).ok).toBe(true);
		expect((await switchConnection(w.deps, "quickbooks", true)).ok).toBe(true);
		const day = 86_400_000;
		fake.calendar.blocks.set("primary-cal", [
			{
				starts_at: new Date(START.getTime() + day),
				ends_at: new Date(START.getTime() + day + 3_600_000),
			},
		]);
		fake.quickbooks.invoices = [
			{
				id: "130",
				number: "1042",
				customer_name: "Acme Ltd",
				customer_email: "ap@acme.test",
				txn_on: "2029-11-01",
				due_on: "2029-12-01",
				total: 1500,
				balance: 1234.5,
				currency: "CAD",
			},
			{
				id: "131",
				number: "1043",
				customer_name: "Bo",
				customer_email: null,
				txn_on: "2029-12-01",
				due_on: "2030-02-01",
				total: 200,
				balance: 200,
				currency: "CAD",
			},
		];
		// Twice each: the second read deletes what the first wrote.
		for (const _ of [1, 2]) {
			expect(await syncConnection(w.deps, fake.kit, "calendar")).toMatchObject({
				outcome: "ok",
				counts: { busy: 1 },
			});
			expect(
				await syncConnection(w.deps, fake.kit, "quickbooks"),
			).toMatchObject({ outcome: "ok" });
		}
		expect(await count(w.owner, connectionBusy)).toBe(1);
		// Paid at QuickBooks: deleted at the next read (DELETE ... WHERE external_id NOT IN).
		fake.quickbooks.invoices = fake.quickbooks.invoices.filter(
			(i) => i.id !== "130",
		);
		await syncConnection(w.deps, fake.kit, "quickbooks");
		expect(
			(await w.owner.db.select().from(connectionInvoices)).map(
				(i) => i.externalId,
			),
		).toEqual(["131"]);
		// None open: every invoice deleted (DELETE with no WHERE).
		fake.quickbooks.invoices = [];
		await syncConnection(w.deps, fake.kit, "quickbooks");
		expect(await count(w.owner, connectionInvoices)).toBe(0);

		// A decided draft past its 30 days, purged by the office role.
		const old = new Date(START.getTime() - 40 * day);
		await w.owner.db.insert(connectionDrafts).values({
			id: "00000000-0000-4000-8000-0000000000d1",
			connection: "quickbooks",
			kind: "invoice_reminder",
			state: "done",
			sourceKey: "reminder:old",
			title: "Old reminder",
			payload: "Old words",
			payloadSha256: "0".repeat(64),
			target: {},
			createdAt: old,
			expiresAt: old,
			decidedAt: old,
		});
		expect(await purgeOldConnectionRecords(w.deps)).toEqual({
			drafts: 1,
			invoices: 0,
		});
		expect(await count(w.owner, connectionDrafts)).toBe(0);
	});

	test("Turn off and narrowing forget what was read; Disconnect forgets the mailbox ids", async () => {
		await syncConnection(w.deps, fake.kit, "calendar");
		expect(await count(w.owner, connectionBusy)).toBe(1);
		expect((await switchConnection(w.deps, "calendar", false)).ok).toBe(true);
		expect(await count(w.owner, connectionBusy)).toBe(0);

		fake.quickbooks.invoices = [
			{
				id: "140",
				number: "1050",
				customer_name: "Cy",
				customer_email: null,
				txn_on: "2029-12-01",
				due_on: "2030-02-01",
				total: 10,
				balance: 10,
				currency: "CAD",
			},
		];
		await syncConnection(w.deps, fake.kit, "quickbooks");
		expect(await count(w.owner, connectionInvoices)).toBe(1);
		expect((await setUses(w.deps, "quickbooks", [])).ok).toBe(true);
		expect(await count(w.owner, connectionInvoices)).toBe(0);

		await connectNow(w.owner, fake, "gmail", ["read_inquiries"]);
		expect((await switchConnection(w.deps, "gmail", true)).ok).toBe(true);
		fake.gmail.add("Label_1", {
			id: "m1",
			thread_id: "t-m1",
			from: "jane@example.test",
			subject: "New deck",
			message_id: "<m1@mail.example.test>",
			references: null,
			received_at: START,
			text: "Could you build a deck?",
		});
		expect(await syncConnection(w.deps, fake.kit, "gmail")).toMatchObject({
			outcome: "ok",
		});
		expect(await count(w.owner, connectionSeen)).toBe(1);
		expect(await disconnectConnection(w.deps, fake.kit, "gmail")).toMatchObject(
			{ ok: true },
		);
		expect(await count(w.owner, connectionSeen)).toBe(0);
	});

	test("the style page learns (trimming), and Reset forgets", async () => {
		await setStyleEnabled(w.deps, true);
		expect(
			(await addStyleSample(w.deps, "Thanks, see you Tuesday. Cheers")).ok,
		).toBe(true);
		// The learner swallows a refusal, so its answer is the proof it could trim.
		expect(
			await learnFromApproved(w.deps, {
				body: "Sounds good, talk soon.",
				template: "owner_draft",
				contact_id: null,
			}),
		).toBe(true);
		expect(await count(w.owner, writingStyleObservations)).toBe(2);
		await resetStyle(w.deps);
		expect(await count(w.owner, writingStyleObservations)).toBe(0);
		expect(await count(w.owner, writingStyleSettings)).toBe(1);
	});

	test("DELETE anywhere else, and TRUNCATE anywhere, is still refused; the checker finds nothing", async () => {
		for (const table of [
			"contacts",
			"connections",
			"writing_style_settings",
			"owner_routines",
			"invoices",
			...APPEND_ONLY_TABLES,
		])
			expect(await sqlState(w.runtime, `DELETE FROM ${table}`), table).toBe(
				"42501",
			);
		for (const table of OFFICE_DELETE_TABLES)
			expect(
				await sqlState(w.runtime, `TRUNCATE ${table}`),
				`TRUNCATE ${table}`,
			).toBe("42501");
		const c = await w.scratch.client("owner");
		try {
			const q = async (sql: string, params: unknown[]) =>
				(await c.query(sql, params)).rows;
			const roles = {
				runtime_role: w.scratch.runtime_role,
				owner_role: w.scratch.owner_role,
			};
			expect(await checkRuntimeRole(q, roles, "office")).toEqual([]);
			// The same role judged as a public one is told what is not its own.
			expect(await checkRuntimeRole(q, roles, "public")).toContain(
				"deletes_office_records",
			);
		} finally {
			await c.end();
		}
	});
});

describe("the public role", () => {
	let w: World;
	beforeAll(async () => {
		w = await world("public");
	});
	afterAll(async () => {
		await w?.scratch.drop();
	});

	test("deletes nowhere, the office's five tables included, even after holding the office grants", async () => {
		for (const table of OFFICE_DELETE_TABLES)
			expect(await sqlState(w.runtime, `DELETE FROM ${table}`), table).toBe(
				"42501",
			);
		// A role granted as the office first, then as public: the tenth statement takes DELETE back.
		const c = await w.scratch.client("owner");
		try {
			const roles = {
				runtime_role: w.scratch.runtime_role,
				owner_role: w.scratch.owner_role,
			};
			expect(await applyRuntimeGrants(c, roles, "office")).toEqual({
				ok: true,
				statements: STATEMENT_COUNT,
			});
			expect(await sqlState(w.runtime, "DELETE FROM connection_busy")).toBe(
				"ok",
			);
			expect(await applyRuntimeGrants(c, roles, "public")).toEqual({
				ok: true,
				statements: STATEMENT_COUNT,
			});
		} finally {
			await c.end();
		}
		for (const table of OFFICE_DELETE_TABLES)
			expect(await sqlState(w.runtime, `DELETE FROM ${table}`), table).toBe(
				"42501",
			);
	});
});
