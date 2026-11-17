// D-030 round 2, CAP-9 (CR-3) on a real PostgreSQL server: a capped call's greeting never waits
// on the owner alert.
//
// The setup makes one alert writer stall while it holds the alert's lock, without knowing how
// the lock is taken: a holder session H locks the tasks table against inserts (EXCLUSIVE mode
// still lets reads through). Capped call X starts its alert, takes the alert's lock, and waits
// on H at its insert. Then capped call Y arrives. Y's greeting must complete while H still
// holds, and Y must never wait for a lock (a waiting alert would hold a server session per
// capped caller). Only then is H released. Proved by ordering and explicit gates, never by
// elapsed time: the only deadline is the test's own timeout.
//
// Afterwards there is exactly one alert for the cap in the window, both when X then writes it
// (H commits) and when X fails without writing it (its waiting statement is cancelled, which
// aborts its transaction and frees the lock; then H rolls back):
// then the next capped call writes it. Run only through `pnpm test:pg`.
import { and, eq, gt, lt } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import type { Database } from "../../src/db/client.js";
import { tasks } from "../../src/db/schema.js";
import { SPEND_CAP_ALERT_TITLES } from "../../src/services/spend_cap_alerts.js";
import { START } from "../integration/services/support.js";
import { createScratchPg, type ScratchPg } from "./support.js";
import {
	capConfig,
	grantRuntime,
	greetingPath,
	lockWaiters,
	onePollTick,
	sessionFactory,
	waitForLockWaiters,
	watch,
} from "./w2_r3b_pg_support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const DAY_MS = 86_400_000;

let scratch: ScratchPg;
beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
});
afterAll(async () => {
	await scratch?.drop();
});

const newSession = sessionFactory("w2r3b-lock");
const config = capConfig(1, 50, 50);
const WITHHELD_TITLE = SPEND_CAP_ALERT_TITLES.withheld;

/** Withheld-cap alerts in the window around `at` (each test runs in a window of its own). */
async function withheldAlerts(db: Database, at: Date): Promise<number> {
	const rows = await db
		.select()
		.from(tasks)
		.where(
			and(
				eq(tasks.title, WITHHELD_TITLE),
				gt(tasks.createdAt, new Date(at.getTime() - DAY_MS)),
				lt(tasks.createdAt, new Date(at.getTime() + DAY_MS)),
			),
		);
	return rows.length;
}

/** Settles a promise for clean-up, ignoring its outcome. */
const settle = (p: Promise<unknown> | undefined) =>
	p?.then(
		() => {},
		() => {},
	);

describe.each([
	{ variant: "the stalled alert writer then writes it", holderEnds: "commit" },
	{
		variant:
			"the stalled alert writer then fails without writing it; the next capped call writes it",
		holderEnds: "rollback",
	},
] as const)("CAP-9 (CR-3) $variant", ({ holderEnds }) => {
	test(`CAP-9 while the withheld alert's writer stalls holding its lock, a capped withheld caller still hears the capped greeting; then exactly one alert (${holderEnds})`, async () => {
		const day = holderEnds === "commit" ? 500 : 520;
		const clock = new ManualClock(new Date(START.getTime() + day * DAY_MS));
		const pools = Array.from({ length: 4 }, () =>
			scratch.connect("runtime", 3),
		);
		const [pw, px, py, pz] = pools;
		if (!pw || !px || !py || !pz) throw new Error("no pool");
		const holder = await scratch.client("owner");
		let holding = false;
		let xAll: Promise<unknown> | undefined;
		let yGreet: Promise<unknown> | undefined;
		try {
			// The withheld bucket's one model-path call.
			const w = newSession(pw.db, clock, config, null);
			expect(await greetingPath(w)).toBe("model");
			await w.end("caller_hangup");
			expect(await withheldAlerts(pw.db, clock.now())).toBe(0);

			// H: inserts into tasks wait from here on.
			await holder.query("begin");
			holding = true;
			await holder.query("lock table tasks in exclusive mode");

			// X trips the cap; its alert writer stalls at its insert, holding the alert's lock.
			const x = newSession(px.db, clock, config, null);
			const xPath = watch(greetingPath(x));
			// Round 3: end() no longer waits for the alert; the drain does.
			const xRun = watch(
				xPath.promise
					.then(() => x.end("caller_hangup"))
					.then(() => newSession.drain()),
			);
			xAll = xRun.promise;
			const [xPid] = await waitForLockWaiters(
				scratch,
				1,
				xRun.promise,
				"X's alert",
			);

			// Y trips the same cap while X's writer stalls. Y's greeting must complete with H
			// still holding, and Y must never become a second lock waiter.
			const y = newSession(py.db, clock, config, null);
			const yPath = watch(greetingPath(y));
			yGreet = yPath.promise;
			for (;;) {
				if (yPath.done()) break;
				const waiting = await lockWaiters(scratch);
				expect(
					waiting.length,
					"Y's greeting waits for a lock behind the stalled alert writer",
				).toBeLessThan(2);
				await onePollTick();
			}
			expect(await yPath.promise).toBe("capped");
			await y.end("caller_hangup");
			expect(await lockWaiters(scratch), "only X's alert writer waits").toEqual(
				[xPid],
			);
			expect(holding).toBe(true);

			if (holderEnds === "commit") {
				// Only now is H released: X's writer goes on and writes the one alert.
				await holder.query("commit");
				holding = false;
				await xRun.promise;
				expect(await withheldAlerts(pw.db, clock.now())).toBe(1);
			} else {
				// X's writer fails without writing: its waiting statement is cancelled (its
				// transaction aborts and lets go of the lock), then H rolls back.
				expect(
					await scratch.admin("select pg_cancel_backend($1) as ok", [xPid]),
				).toEqual([{ ok: true }]);
				await settle(xRun.promise);
				await holder.query("rollback");
				holding = false;
				expect(await withheldAlerts(pw.db, clock.now())).toBe(0);
				// The next capped call writes the alert nobody wrote.
				const z = newSession(pz.db, clock, config, null);
				expect(await greetingPath(z)).toBe("capped");
				await z.end("caller_hangup");
				await newSession.drain(); // round 3
				expect(await withheldAlerts(pw.db, clock.now())).toBe(1);
			}
			// A further capped call in the window adds none.
			const z2 = newSession(pz.db, clock, config, null);
			expect(await greetingPath(z2)).toBe("capped");
			await z2.end("caller_hangup");
			await newSession.drain(); // round 3
			expect(await withheldAlerts(pw.db, clock.now())).toBe(1);
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await settle(xAll);
			await settle(yGreet);
			for (const p of pools) await p.close().catch(() => {});
		}
	});
});
