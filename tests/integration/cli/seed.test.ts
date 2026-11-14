import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { count, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runSeed } from "../../../src/cli/seed.js";
import {
	appointments,
	calls,
	contacts,
	leads,
	products,
	tasks,
} from "../../../src/db/schema.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { expectPresent } from "../../support/narrow.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { capture } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

const run = (argv: string[], env: Record<string, string | undefined> = {}) => {
	const c = capture();
	return runSeed(argv, { deps, env, ...c.io }).then((code) => ({ code, ...c }));
};

async function counts() {
	const one = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
	return {
		contacts: await one(deps.db.select({ n: count() }).from(contacts)),
		calls: await one(deps.db.select({ n: count() }).from(calls)),
		leads: await one(deps.db.select({ n: count() }).from(leads)),
		appointments: await one(deps.db.select({ n: count() }).from(appointments)),
		tasks: await one(deps.db.select({ n: count() }).from(tasks)),
		products: await one(deps.db.select({ n: count() }).from(products)),
	};
}

describe("pnpm seed", () => {
	test("inserts a fictional demo set, every row flagged is_seeded", async () => {
		const r = await run([]);
		expect(r.code).toBe(0);
		const total = await counts();
		expect(total.contacts).toBe(3);
		expect(total.products).toBe(3);
		for (const [table, flag] of [
			[contacts, contacts.isSeeded],
			[calls, calls.isSeeded],
			[leads, leads.isSeeded],
			[appointments, appointments.isSeeded],
			[tasks, tasks.isSeeded],
			[products, products.isSeeded],
		] as const) {
			const [unflagged] = await deps.db
				.select({ n: count() })
				.from(table)
				.where(eq(flag, false));
			expect(unflagged?.n, String(table)).toBe(0);
		}
		const people = await deps.db.select().from(contacts);
		for (const p of people) {
			expect(p.fullName).toMatch(/^Demo Caller /);
			expect(p.phoneE164).toMatch(/^\+120255501\d\d$/);
		}
		const items = await deps.db.select().from(products);
		expect(items.map((p) => p.name).sort()).toEqual([
			"Demo product A",
			"Demo product B",
			"Demo product C",
		]);
		expect(r.out.join("")).toMatch(/fictional/i);
		expect(r.out.join("")).toMatch(/\+1/);
	});

	test("is idempotent", async () => {
		await run([]);
		const first = await counts();
		const again = await run([]);
		expect(again.code).toBe(0);
		expect(await counts()).toEqual(first);
		expect(again.out.join("")).toMatch(/already/i);
	});

	test("is idempotent after a seeded contact was deleted: the tombstone stays, nothing is resurrected", async () => {
		await run([]);
		const [victim] = await deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.phoneE164, "+12025550101"));
		const deleted = await deleteContactData(deps, victim?.id ?? "", "admin");
		expect(deleted.ok).toBe(true);
		const before = await counts();
		const again = await run([]);
		expect(again.code, again.err.join("")).toBe(0);
		expect(await counts()).toEqual(before);
		const [row] = await deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.id, victim?.id ?? ""));
		expect(row?.fullName).toBeNull();
		expect(row?.phoneE164).toBeNull();
		expect(expectPresent(row).deletedAt).not.toBeNull();
		expect(again.out.join("")).toMatch(/already/i);
	});

	test("refuses to run when NODE_ENV=production, even with --force-demo", async () => {
		for (const argv of [[], ["--force-demo"]]) {
			const r = await run(argv, { NODE_ENV: "production" });
			expect(r.code).toBe(1);
			expect(r.err.join("")).toMatch(/production/i);
		}
		expect((await counts()).contacts).toBe(0);
	});

	test("refuses when real contacts exist unless --force-demo", async () => {
		await deps.db.insert(contacts).values({ fullName: "Real Person" });
		const refused = await run([]);
		expect(refused.code).toBe(1);
		expect(refused.err.join("")).toMatch(/--force-demo/);
		expect((await counts()).contacts).toBe(1);
		const forced = await run(["--force-demo"]);
		expect(forced.code).toBe(0);
		expect((await counts()).contacts).toBe(4);
	});

	test("never writes the business config", async () => {
		const path = join(
			import.meta.dirname,
			"../../../config/business/business.yaml",
		);
		const hash = () =>
			createHash("sha256").update(readFileSync(path)).digest("hex");
		const before = hash();
		await run([]);
		expect(hash()).toBe(before);
	});

	test("unknown flag exits 2", async () => {
		const r = await run(["--bogus"]);
		expect(r.code).toBe(2);
		expect((await counts()).contacts).toBe(0);
	});
});
