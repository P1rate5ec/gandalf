// Sweep SB-2 (CR3-1, CR3-2), pins added beside the frozen CAP-15 and CAP-16 proofs
// (w2_r3d_alert_abandon.test.ts, w2_r3d_two_caps.test.ts, w2_r3d_close_order_http.test.ts):
//
// - SB2-1: an alert abandoned at any statement of its transaction writes nothing AND leaves
//   nothing behind that stops the next one: the next capped call (a new process: no signal)
//   writes the alert, exactly one; the one after finds it ("exists"). Exactly one alert per cap
//   per window still holds.
// - SB2-2: an alert whose process abandoned it before it was called begins no transaction and
//   issues no statement (the check before the transaction).
// - SB2-3: an alert abandoned while its transaction is being opened (before its first
//   statement) issues no statement (the first check inside the transaction).
// - SB2-4: an abandonment is not a failure: a call over two caps abandoned inside the first
//   cap's transaction logs nothing as failed and does not go on to the second cap.
//
// Abandoned exactly at a point by a hook that awaits the tracker's close() with a bound that
// passes at once (an injected wait). No real timer, no wall clock.
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	createOwnerAlerts,
	type OwnerAlertSignal,
} from "../../../src/receptionist/owner_alerts.js";
import {
	raiseSpendCapAlert,
	SPEND_CAP_ALERT_TITLES,
	SpendCapAlertAbandoned,
} from "../../../src/services/spend_cap_alerts.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
} from "../../support/hooked_db.js";
import { nextMacrotask } from "../../support/until.js";
import {
	type CapHarness,
	identified,
	openCapHarness,
	START,
} from "./w2_r3_caps_support.js";
import {
	captureSessionLogger,
	gate,
	processWatch,
} from "./w2_r3c_owner_alerts_support.js";

let raw: HookedDatabase | undefined;
let h: CapHarness | undefined;
afterEach(async () => {
	if (raw !== undefined) {
		raw.beforeStatement = null;
		raw.beforeTransaction = null;
	}
	await raw?.close();
	raw = undefined;
	if (h !== undefined) {
		h.db.beforeStatement = null;
		h.db.beforeTransaction = null;
	}
	await h?.close();
	h = undefined;
});

const POINTS = {
	try_lock: /pg_try_advisory_xact_lock/i,
	look_up: /^\s*select\b[\s\S]*\bfrom "tasks"/i,
	task_insert: /^\s*insert into "tasks"/i,
	audit_insert: /^\s*insert into "audit_events"/i,
} as const;
type Point = keyof typeof POINTS;

/** What the driver sends to open and end a transaction: not a statement of the alert's own. */
const TRANSACTION_CONTROL =
	/^\s*(begin|commit|rollback|end|savepoint|release|set transaction)\b/i;
const TITLE = SPEND_CAP_ALERT_TITLES.withheld;

async function openRaw() {
	raw = await createHookedTestDatabase();
	return {
		db: raw,
		services: {
			db: raw.db,
			clock: new ManualClock(START),
			ids: new SequentialIdGenerator(),
			config: parseBusinessConfig({}),
		},
	};
}

async function alertTasks(db: HookedDatabase): Promise<number> {
	const [row] = await db.raw(
		"select count(*)::int as n from tasks where title = $1",
		[TITLE],
	);
	return Number(row?.n);
}

describe("SB2-1 (CR3-1) an abandoned alert leaves nothing that stops the next one", () => {
	test.each(["try_lock", "look_up", "task_insert", "audit_insert"] as const)(
		"SB2-1 abandoned at %s: nothing written; the next capped call writes exactly one alert; the one after finds it",
		async (point: Point) => {
			const { db, services } = await openRaw();
			const alerts = createOwnerAlerts({ wait: async () => {} });
			let reached = false;
			db.beforeStatement = async (s) => {
				if (!reached && s.inTransaction && POINTS[point].test(s.sql)) {
					reached = true;
					await alerts.close(); // the bound passes at once: abandoned here
				}
			};
			const settled = gate();
			expect(
				alerts.start(async (signal: OwnerAlertSignal) => {
					try {
						await raiseSpendCapAlert(
							services,
							{ cap: "withheld", started_at: START },
							signal,
						);
					} catch {
						// abandoned: it must have written nothing
					} finally {
						settled.open();
					}
				}),
			).toBe(true);
			await settled.promise;
			db.beforeStatement = null;
			expect(reached).toBe(true);
			expect(await alertTasks(db), "the abandoned alert was written").toBe(0);

			// The next capped call, in the next process (no signal): written, exactly once.
			const next = await raiseSpendCapAlert(services, {
				cap: "withheld",
				started_at: new Date(START.getTime() + 60_000),
			});
			expect(next.raised, JSON.stringify(next)).toBe(true);
			const after = await raiseSpendCapAlert(services, {
				cap: "withheld",
				started_at: new Date(START.getTime() + 120_000),
			});
			expect(after).toEqual({ raised: false, skipped: "exists" });
			expect(await alertTasks(db)).toBe(1);
			const [audit] = await db.raw(
				"select count(*)::int as n from audit_events where action = 'task_created' and entity_type = 'task'",
			);
			expect(Number(audit?.n)).toBe(1);
		},
	);
});

// Fix round 1 (review R4): the CR3-1 check (after the audit insert) is pinned for every cap the
// alert code has, not only the withheld one: a check skipped for one cap is caught for that cap.
describe("SB2-1 r1 (CR3-1, review R4) the check after the audit insert holds for the shared and the per-number cap too", () => {
	test.each(["per_day", "per_number"] as const)(
		"SB2-1 r1 %s abandoned at the audit insert: nothing written; the next capped call writes exactly one alert",
		async (cap) => {
			const { db, services } = await openRaw();
			const title = SPEND_CAP_ALERT_TITLES[cap];
			const count = async (): Promise<number> => {
				const [row] = await db.raw(
					"select count(*)::int as n from tasks where title = $1",
					[title],
				);
				return Number(row?.n);
			};
			const alerts = createOwnerAlerts({ wait: async () => {} });
			let reached = false;
			db.beforeStatement = async (s) => {
				if (!reached && s.inTransaction && POINTS.audit_insert.test(s.sql)) {
					reached = true;
					await alerts.close(); // the bound passes at once: abandoned here
				}
			};
			const settled = gate();
			let outcome = "none";
			alerts.start(async (signal: OwnerAlertSignal) => {
				try {
					const r = await raiseSpendCapAlert(
						services,
						{ cap, started_at: START },
						signal,
					);
					outcome = `returned ${JSON.stringify(r)}`;
				} catch (error) {
					outcome =
						error instanceof SpendCapAlertAbandoned ? "abandoned" : "failed";
				} finally {
					settled.open();
				}
			});
			await settled.promise;
			db.beforeStatement = null;
			expect(reached).toBe(true);
			expect(outcome).toBe("abandoned");
			expect(await count(), "the abandoned alert was written").toBe(0);
			const next = await raiseSpendCapAlert(services, {
				cap,
				started_at: new Date(START.getTime() + 60_000),
			});
			expect(next.raised, JSON.stringify(next)).toBe(true);
			expect(await count()).toBe(1);
		},
	);
});

describe("SB2-2 and SB2-3 (CR3-2) abandoned before its first statement", () => {
	test("SB2-2 called with a signal already abandoned: it throws the abandonment, begins no transaction and issues no statement", async () => {
		const { db, services } = await openRaw();
		let transactions = 0;
		const statements: string[] = [];
		db.beforeTransaction = () => {
			transactions += 1;
		};
		db.beforeStatement = (s) => {
			statements.push(s.sql);
		};
		await expect(
			raiseSpendCapAlert(
				services,
				{ cap: "withheld", started_at: START },
				{ abandoned: true },
			),
		).rejects.toBeInstanceOf(SpendCapAlertAbandoned);
		expect(transactions).toBe(0);
		expect(statements).toEqual([]);
	});

	test("SB2-3 abandoned while its transaction is being opened: no statement of its own is issued and nothing is written", async () => {
		const { db, services } = await openRaw();
		const signal = { abandoned: false };
		db.beforeTransaction = () => {
			signal.abandoned = true;
		};
		const statements: string[] = [];
		db.beforeStatement = (s) => {
			if (!TRANSACTION_CONTROL.test(s.sql)) statements.push(s.sql);
		};
		await expect(
			raiseSpendCapAlert(
				services,
				{ cap: "withheld", started_at: START },
				signal,
			),
		).rejects.toBeInstanceOf(SpendCapAlertAbandoned);
		db.beforeStatement = null;
		db.beforeTransaction = null;
		expect(statements).toEqual([]);
		expect(await alertTasks(db)).toBe(0);
	});
});

describe("SB2-4 (CR3-2) an abandonment is not a failure", () => {
	test("SB2-4 a call over two caps abandoned inside the first cap's transaction: nothing logged as failed, the second cap not attempted, nothing written", async () => {
		const log = captureSessionLogger();
		const alerts = createOwnerAlerts({
			wait: async () => {},
			logger: log.logger,
		});
		h = await openCapHarness({
			config: {
				limits: { max_calls_per_number_per_day: 1, max_calls_per_day: 1 },
			},
			owner_alerts: alerts,
			logger: log.logger,
		});
		expect(await h.greetAndHangUp(identified(1))).toBe("model");
		let looks = 0;
		let tryLocks = 0;
		h.db.beforeStatement = async (s) => {
			if (!s.inTransaction) return;
			if (POINTS.try_lock.test(s.sql)) tryLocks += 1;
			if (POINTS.look_up.test(s.sql)) {
				looks += 1;
				if (looks === 1) await alerts.close(); // abandoned in the first cap's look-up
			}
		};
		const watch = processWatch();
		try {
			expect(await h.greetAndHangUp(identified(1))).toBe("capped");
			await alerts.drain();
			// The embedded database runs one thing at a time: this answers after the alert's work.
			await h.db.raw("select 1");
			for (let i = 0; i < 5; i++) await nextMacrotask();
			expect(looks).toBe(1);
			expect(tryLocks).toBe(1);
			expect(
				log.entries.filter((e) =>
					/spend_cap_alert_failed|owner_alert_failed/.test(
						String(e.fields.event),
					),
				),
			).toEqual([]);
			const titles = (await h.tasks()).map((t) => t.title);
			expect(titles).not.toContain(SPEND_CAP_ALERT_TITLES.per_number);
			expect(titles).not.toContain(SPEND_CAP_ALERT_TITLES.per_day);
			expect(watch.uncaught).toEqual([]);
			expect(watch.unhandled).toEqual([]);
		} finally {
			watch.stop();
		}
	});
});
