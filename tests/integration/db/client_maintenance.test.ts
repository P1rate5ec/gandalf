import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import * as client from "../../../src/db/client.js";
import { isDatabaseUnavailable } from "../../../src/receptionist/dependency_error.js";
import {
	FAST_LIMITS,
	openPg,
	rejection,
	unavailable,
} from "../../support/db_edge.js";
import {
	delay,
	type FakePgServer,
	OK,
	SILENT,
	startFakePgServer,
} from "../../support/fake_pg_server.js";

/**
 * DB-8 (D-031): the start-up migration runs under the separate, longer maintenance
 * timeout, never under the per-turn limits, and never without a limit. The migrations
 * here are tiny folders written for the test; the real-server proof is in
 * tests/postgres/db_edge.pgtest.ts.
 */

const MAINTENANCE_READ_DEADLINE_MS =
	FAST_LIMITS.maintenanceTimeoutMs +
	(FAST_LIMITS.readDeadlineMs - FAST_LIMITS.statementTimeoutMs);

let fake: FakePgServer | undefined;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const c of cleanups.splice(0).reverse()) await c();
	await fake?.close();
	fake = undefined;
});

/** A drizzle migrations folder holding one migration with these statements. */
function migrationsFolder(statements: readonly string[]): string {
	const dir = mkdtempSync(join(tmpdir(), "db-edge-migrations-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "meta"));
	writeFileSync(
		join(dir, "meta", "_journal.json"),
		JSON.stringify({
			version: "7",
			dialect: "postgresql",
			entries: [
				{
					idx: 0,
					version: "7",
					when: 1_700_000_000_000,
					tag: "0000_test",
					breakpoints: true,
				},
			],
		}),
	);
	writeFileSync(
		join(dir, "0000_test.sql"),
		statements.join("\n--> statement-breakpoint\n"),
	);
	return dir;
}

type Migrate = (
	db: unknown,
	options?: { migrationsFolder?: string },
) => Promise<void>;
const migrate = client.migrate as unknown as Migrate;

/**
 * None of these tests provokes the connect deadline, so it is generous: on a slow machine
 * it cannot fire before the maintenance or read deadline the tests do mean to measure.
 */
const LIMITS = { ...FAST_LIMITS, connectTimeoutMs: 30_000 };

async function open(f: FakePgServer) {
	const handle = await openPg(f.url(), { limits: LIMITS });
	cleanups.push(() => handle.close().catch(() => undefined));
	return handle;
}

describe("DB-8 the start-up migration runs under the maintenance timeout", () => {
	test("DB-8 the migration session's statement timeout is the maintenance value, set before any migration statement", {
		timeout: 20_000,
	}, async () => {
		fake = await startFakePgServer();
		const handle = await open(fake);
		await migrate(handle.db, {
			migrationsFolder: migrationsFolder(["select 'migration one'"]),
		});
		const session = fake.connections.find((c) =>
			c.statements.includes("select 'migration one'"),
		);
		expect(session).toBeDefined();
		const setAt = session?.statements.findIndex((s) =>
			/set_config\('statement_timeout'/i.test(s),
		);
		const firstMigration = session?.statements.indexOf(
			"select 'migration one'",
		);
		expect(setAt).toBeGreaterThanOrEqual(0);
		expect(setAt).toBeLessThan(firstMigration ?? -1);
		expect(session?.boundValues).toContain(
			String(FAST_LIMITS.maintenanceTimeoutMs),
		);
	});

	test("DB-8 a migration statement slower than the per-turn read deadline still completes", {
		timeout: 20_000,
	}, async () => {
		const slowMs = FAST_LIMITS.readDeadlineMs + 400;
		expect(slowMs).toBeLessThan(MAINTENANCE_READ_DEADLINE_MS);
		fake = await startFakePgServer({
			respond: (s) => (s.includes("slow migration") ? delay(slowMs) : OK),
		});
		const handle = await open(fake);
		await expect(
			migrate(handle.db, {
				migrationsFolder: migrationsFolder(["select 'slow migration'"]),
			}),
		).resolves.toBeUndefined();
	});

	test("DB-8 a migration on a server that goes silent ends typed at the maintenance read deadline, not the per-turn one, and not never", {
		timeout: 20_000,
	}, async () => {
		fake = await startFakePgServer({
			respond: (s) => (s.includes("silent migration") ? SILENT : OK),
		});
		const handle = await open(fake);
		const { error, ms } = await rejection(() =>
			migrate(handle.db, {
				migrationsFolder: migrationsFolder(["select 'silent migration'"]),
			}),
		);
		expect(unavailable(error)?.reason).toBe("read_deadline");
		expect(isDatabaseUnavailable(error)).toBe(true);
		expect(ms).toBeGreaterThanOrEqual(MAINTENANCE_READ_DEADLINE_MS - 25);
	});

	test("DB-8 the maintenance session is never handed to a per-turn query afterwards", {
		timeout: 20_000,
	}, async () => {
		fake = await startFakePgServer();
		const handle = await open(fake);
		await migrate(handle.db, {
			migrationsFolder: migrationsFolder(["select 'migration two'"]),
		});
		await handle.db.execute(sql`select 'per turn'`);
		const maintenance = fake.connections.find((c) =>
			c.statements.includes("select 'migration two'"),
		);
		const turn = fake.connections.find((c) =>
			c.statements.includes("select 'per turn'"),
		);
		expect(turn).toBeDefined();
		expect(turn).not.toBe(maintenance);
		expect(turn?.statements.some((s) => /set_config/i.test(s))).toBe(false);
		expect(turn?.params.statement_timeout).toBe(
			String(FAST_LIMITS.statementTimeoutMs),
		);
	});

	test("DB-8 a client cannot be built without a maintenance limit", async () => {
		fake = await startFakePgServer();
		for (const maintenanceTimeoutMs of [
			0,
			Number.NaN,
			-1,
			Number.POSITIVE_INFINITY,
		]) {
			const { error } = await rejection(() =>
				openPg(fake?.url() ?? "", {
					limits: { ...FAST_LIMITS, maintenanceTimeoutMs },
				}),
			);
			expect((error as Error).name).toBe("DatabaseConfigError");
		}
	});
});
