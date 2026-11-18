// Sweep SB-2 (CR3-1) on a real PostgreSQL server: an owner alert abandoned while its audit insert
// is in flight writes nothing. The driver finishes that statement, and the check after it rolls
// the transaction back, so neither the alert task nor its audit row is committed after close
// began; the next capped call then writes exactly one alert.
//
// Made deterministic with a lock gate, never with time: a holder session H locks the audit table
// against inserts (EXCLUSIVE mode; reads still pass). The alert takes its advisory lock, looks
// up, inserts its task, and waits at its audit insert behind H (seen as the one lock waiter on
// the scratch database, its statement the audit insert). The process then closes its owner
// alerts (the bound passes at once: abandoned), and only then is H released: the audit insert
// completes after close began. The scratch pool sets no lock or statement limit, so the wait
// lasts as long as the test needs. Run only through `pnpm test:pg`.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../src/config/business.js";
import {
	createOwnerAlerts,
	type OwnerAlertSignal,
} from "../../src/receptionist/owner_alerts.js";
import {
	raiseSpendCapAlert,
	SPEND_CAP_ALERT_TITLES,
	SpendCapAlertAbandoned,
} from "../../src/services/spend_cap_alerts.js";
import { START } from "../integration/services/support.js";
import { createScratchPg, type ScratchPg } from "./support.js";
import { grantRuntime, waitForLockWaiters } from "./w2_r3b_pg_support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const TITLE = SPEND_CAP_ALERT_TITLES.withheld;

let scratch: ScratchPg;
beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
});
afterAll(async () => {
	await scratch?.drop();
});

async function counts(): Promise<{ tasks: number; audits: number }> {
	const [t] = await scratch.admin(
		"select count(*)::int as n from tasks where title = $1",
		[TITLE],
	);
	const [a] = await scratch.admin(
		"select count(*)::int as n from audit_events where action = 'task_created' and entity_type = 'task' and data->>'cap' = 'withheld'",
	);
	return { tasks: Number(t?.n), audits: Number(a?.n) };
}

describe("SB-2 (CR3-1) on PostgreSQL: an alert abandoned during its audit insert writes nothing", () => {
	test("SB-2 the audit insert completes after close began; the alert rolls back (no task, no audit row, its advisory lock gone); the next capped call writes exactly one", async () => {
		const conn = scratch.connect("runtime", 2);
		const services = {
			db: conn.db,
			clock: new ManualClock(START),
			ids: new SequentialIdGenerator(),
			config: parseBusinessConfig({}),
		};
		const holder = await scratch.client("owner");
		let holding = false;
		let outcome: Promise<string> | undefined;
		try {
			await holder.query("begin");
			holding = true;
			await holder.query("lock table audit_events in exclusive mode");

			const alerts = createOwnerAlerts({ wait: async () => {} });
			let finish: (how: string) => void = () => {};
			outcome = new Promise<string>((resolve) => {
				finish = resolve;
			});
			expect(
				alerts.start(async (signal: OwnerAlertSignal) => {
					try {
						const result = await raiseSpendCapAlert(
							services,
							{ cap: "withheld", started_at: START },
							signal,
						);
						finish(`returned ${JSON.stringify(result)}`);
					} catch (error) {
						finish(
							error instanceof SpendCapAlertAbandoned
								? "abandoned"
								: `failed ${error instanceof Error ? error.constructor.name : typeof error}`,
						);
					}
				}),
			).toBe(true);

			// The alert waits behind H at its audit insert, after its task insert.
			const [pid] = await waitForLockWaiters(
				scratch,
				1,
				outcome,
				"the alert's audit insert",
			);
			const [activity] = await scratch.admin(
				"select query from pg_stat_activity where pid = $1",
				[pid],
			);
			expect(String(activity?.query)).toMatch(/insert into "audit_events"/i);

			// Close began: the alert is abandoned while its audit insert is in flight.
			await alerts.close();
			expect(alerts.in_flight).toBe(0);
			// Only now does the audit insert go on.
			await holder.query("commit");
			holding = false;
			expect(await outcome).toBe("abandoned");

			expect(await counts(), "written after close began").toEqual({
				tasks: 0,
				audits: 0,
			});
			const advisory = await scratch.admin(
				"select count(*)::int as n from pg_locks l join pg_stat_activity a on a.pid = l.pid where l.locktype = 'advisory' and a.datname = $1",
				[scratch.database],
			);
			expect(Number(advisory[0]?.n)).toBe(0);

			// The next capped call (the next process: no signal) writes it, exactly once.
			const next = await raiseSpendCapAlert(services, {
				cap: "withheld",
				started_at: new Date(START.getTime() + 60_000),
			});
			expect(next.raised, JSON.stringify(next)).toBe(true);
			expect(
				await raiseSpendCapAlert(services, {
					cap: "withheld",
					started_at: new Date(START.getTime() + 120_000),
				}),
			).toEqual({ raised: false, skipped: "exists" });
			expect(await counts()).toEqual({ tasks: 1, audits: 1 });
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await outcome?.catch(() => {});
			await conn.close().catch(() => {});
		}
	});
});
