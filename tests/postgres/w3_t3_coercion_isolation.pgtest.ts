// Wave 3 tasks 3a/3b security review, finding T3-7 (Low). With the database's default isolation
// set to repeatable read, two racing starts both wrote the `config_value_coerced` row: the
// snapshot is taken by the first statement (the advisory lock call) BEFORE it waits, so the second
// start read the database as it was before the first one committed. The fix runs the audit
// transaction as read committed whatever the session's default, so the read after the lock sees a
// row the other start committed. Same deterministic hold as tests/postgres/w3_coercion_race.pgtest.ts:
// an owner session holds `audit_events` in SHARE ROW EXCLUSIVE mode (a SELECT passes, an INSERT
// waits) until both starts wait for a lock.
//
// Run only through `pnpm test:pg` (or its one-file form).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { CoercionNote } from "../../src/config/business.js";
import { auditConfigCoercions } from "../../src/services/config_audit.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";
import { grantRuntime, waitForLockWaiters } from "./w2_r3b_pg_support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const ACTION = "config_value_coerced";
const NOTE: CoercionNote = {
	path: "scheduling.self_service_changes",
	from: "caller_id_match",
	to: "owner_task_only",
};
const OLD_FILE = { scheduling: { self_service_changes: "caller_id_match" } };

let scratch: ScratchPg;
beforeEach(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
	// Every session opened from here on starts its transactions as repeatable read.
	await scratch.admin(
		`alter database ${scratch.database} set default_transaction_isolation = 'repeatable read'`,
	);
});
afterEach(async () => {
	await scratch?.drop();
});

describe("T3-7 on PostgreSQL: repeatable read as the database default", () => {
	// Kills: the audit transaction left at the session's default isolation (the review's
	// reproduction: both starts return 1 and two identical rows are written).
	test("two racing starts write one row, and both succeed", async () => {
		const hold = await scratch.client("owner");
		const a = scratch.connect("runtime", 1);
		const b = scratch.connect("runtime", 1);
		try {
			// The control: the sessions really have repeatable read as their default.
			const shown = await a.db.execute("show default_transaction_isolation");
			expect(shown.rows[0]).toEqual({
				default_transaction_isolation: "repeatable read",
			});
			await hold.query("begin");
			await hold.query("lock table audit_events in share row exclusive mode");
			const startA = auditConfigCoercions(pgServiceDeps(a.db, OLD_FILE));
			const startB = auditConfigCoercions(pgServiceDeps(b.db, OLD_FILE));
			startA.catch(() => {});
			startB.catch(() => {});
			await waitForLockWaiters(
				scratch,
				2,
				Promise.race([startA, startB]),
				"two racing starts under repeatable read",
			);
			await hold.query("commit");
			const written = await Promise.all([startA, startB]);
			expect(written.reduce((sum, n) => sum + n, 0)).toBe(1);
			const rows = await scratch.admin(
				"select data from audit_events where action = $1 order by id",
				[ACTION],
			);
			expect(rows.map((row) => row.data)).toEqual([NOTE]);
		} finally {
			await hold.query("rollback").catch(() => {});
			await hold.end();
			await a.close();
			await b.close();
		}
	});
});
