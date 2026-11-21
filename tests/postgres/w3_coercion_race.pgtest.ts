// Wave 3 task 3a, the task 2a review's T2A-7 under the coordinator's ruling 3 (2026-11-21): a
// `config_value_coerced` row is written only when the newest row for the same path differs, and
// two starts that race on one PostgreSQL database write EXACTLY ONE row between them. Both
// starts succeed. On PGlite (one connection) the pin is in
// tests/integration/services/w3_coercion_change_driven.test.ts; here two server sessions race.
//
// Deterministic proof: an owner session holds `audit_events` in SHARE ROW EXCLUSIVE mode, which
// lets a SELECT through and holds every INSERT back. Starts A and B, each on its own pool (its
// own server session) as the runtime role, are launched together and the test waits until both
// wait for a lock. Then the hold is released.
// - Without a lock that serialises "read the newest row" with "write the row", both have read
//   "no row" by then and both insert: two rows.
// - With a transaction-scoped advisory lock taken before the read (the ruled mechanism), A holds
//   it and waits on the table; B waits on the advisory lock. Released, A writes and commits, B
//   then reads A's row (read committed: a new snapshot per statement) and writes nothing.
// The proof does not name the lock: any lock taken before the read that the runtime role may take
// passes, and any read made before it fails.
//
// Rounds: many starts at once with no hold, as a supervisor's restart storm would make.
//
// Run only through `pnpm test:pg`.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type CoercionNote,
	parseBusinessConfig,
} from "../../src/config/business.js";
import type { Database } from "../../src/db/client.js";
import {
	auditConfigCoercions,
	loadCallConfig,
	prepareServices,
} from "../../src/services/config_audit.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";
import { grantRuntime, waitForLockWaiters } from "./w2_r3b_pg_support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const ACTION = "config_value_coerced";
const PATH = "scheduling.self_service_changes";
const NOTE: CoercionNote = {
	path: PATH,
	from: "caller_id_match",
	to: "owner_task_only",
};
const OLD_FILE = { scheduling: { self_service_changes: "caller_id_match" } };

// The audit trail is append-only (a trigger refuses DELETE), so each proof has its own database.
let scratch: ScratchPg;
beforeEach(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
});
afterEach(async () => {
	await scratch?.drop();
});

async function coercionRows(): Promise<unknown[]> {
	const rows = await scratch.admin(
		"select data from audit_events where action = $1 order by id",
		[ACTION],
	);
	return rows.map((row) => row.data);
}

/** `n` pools of one connection each, as the runtime role: `n` server sessions, `n` processes. */
function sessions(n: number): { db: Database; close(): Promise<void> }[] {
	return Array.from({ length: n }, () => scratch.connect("runtime", 1));
}

/** One start's audit step on its own session. */
function auditOn(db: Database, raw: unknown = OLD_FILE): Promise<number> {
	return auditConfigCoercions(pgServiceDeps(db, raw));
}

describe("T2A-7 on PostgreSQL: two starts racing record a coercion once", () => {
	// Kills: the newest-row check made outside the writing transaction, or inside it with no lock,
	// or with a lock taken only after the read (each lets both starts read "no row").
	test("deterministic: both starts read while the table holds inserts back; one row is written, and both starts succeed", async () => {
		const hold = await scratch.client("owner");
		const [a, b] = sessions(2);
		if (a === undefined || b === undefined) throw new Error("two sessions");
		try {
			await hold.query("begin");
			await hold.query("lock table audit_events in share row exclusive mode");
			const startA = auditOn(a.db);
			const startB = auditOn(b.db);
			startA.catch(() => {});
			startB.catch(() => {});
			await waitForLockWaiters(
				scratch,
				2,
				Promise.race([startA, startB]),
				"two racing starts",
			);
			await hold.query("commit");
			const written = await Promise.all([startA, startB]);
			expect(written.reduce((sum, n) => sum + n, 0)).toBe(1);
			expect(await coercionRows()).toEqual([NOTE]);
		} finally {
			await hold.query("rollback").catch(() => {});
			await hold.end();
			await a.close();
			await b.close();
		}
	});

	// Kills: a lock that serialises only the first record of a path (a changed value racing would
	// still be written twice).
	test("deterministic: after the value changed, two racing starts write one new row", async () => {
		const [seed] = sessions(1);
		if (seed === undefined) throw new Error("one session");
		try {
			expect(await auditOn(seed.db)).toBe(1);
		} finally {
			await seed.close();
		}
		const hold = await scratch.client("owner");
		const [a, b] = sessions(2);
		if (a === undefined || b === undefined) throw new Error("two sessions");
		// The file changed: the loader's note now says `unset` (a note of the same path).
		const withUnset = {
			...parseBusinessConfig(OLD_FILE),
			coerced: [{ ...NOTE, from: "unset" }],
		};
		try {
			await hold.query("begin");
			await hold.query("lock table audit_events in share row exclusive mode");
			const run = (db: Database) =>
				auditConfigCoercions({
					...pgServiceDeps(db, OLD_FILE),
					config: withUnset,
				});
			const startA = run(a.db);
			const startB = run(b.db);
			startA.catch(() => {});
			startB.catch(() => {});
			await waitForLockWaiters(
				scratch,
				2,
				Promise.race([startA, startB]),
				"two racing starts after a change",
			);
			await hold.query("commit");
			const written = await Promise.all([startA, startB]);
			expect(written.reduce((sum, n) => sum + n, 0)).toBe(1);
			expect(await coercionRows()).toEqual([NOTE, { ...NOTE, from: "unset" }]);
		} finally {
			await hold.query("rollback").catch(() => {});
			await hold.end();
			await a.close();
			await b.close();
		}
	});

	// Kills: the same race through the whole start (prepareServices), and a warning dropped by the
	// start that wrote no row (every start still tells its operator).
	test("rounds: eight whole starts at once, five times over, leave one row, and every start warns once", async () => {
		for (let round = 0; round < 5; round++) {
			const pools = sessions(8);
			const warnings: string[][] = pools.map(() => []);
			try {
				await Promise.all(
					pools.map((pool, i) => {
						const deps = pgServiceDeps(pool.db, OLD_FILE);
						const warn = (line: string) => warnings[i]?.push(line);
						const config = loadCallConfig({
							config_path: "/nowhere/business.yaml",
							serves_real_calls: true,
							warn,
							load: () => deps.config,
						});
						return prepareServices({
							db: pool.db,
							clock: deps.clock,
							ids: deps.ids,
							config,
							warn,
						});
					}),
				);
			} finally {
				await Promise.all(pools.map((pool) => pool.close()));
			}
			expect(await coercionRows(), `round ${round}`).toEqual([NOTE]);
			for (const lines of warnings) {
				expect(lines).toHaveLength(1);
				expect(lines[0]).toContain(PATH);
			}
		}
	});
});
