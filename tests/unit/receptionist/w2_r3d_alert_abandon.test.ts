// D-030 sweep (final check of round 3, CR3-1 and CR3-2): an owner alert the process abandons at
// close, at each point of its transaction, and the tracker's own rules.
//
// CAP-15 (CR3-1): an alert abandoned at ANY statement of its transaction writes nothing: no alert
// task and no audit row appear after close began. The last statement (the audit insert) is the
// case the driver's COMMIT still lands today.
// CAP-16 (CR3-2): pins for the mutations the frozen suite let through, each failing on its own:
// the abandonment check before the look-up, before the task insert and before the audit insert
// (abandoned exactly at the statement before each); `start` refuses once close() has begun;
// `drain()` loops until nothing is in flight; the default close bound is a chosen value and
// close() with it waits no longer than it.
//
// The alert is abandoned exactly at a statement by a statement hook that awaits the tracker's
// close() with a bound that passes at once (an injected wait). No real timer, no wall clock.
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	createOwnerAlerts,
	DEFAULT_OWNER_ALERTS_CLOSE_BOUND_MS,
	type OwnerAlertSignal,
	type OwnerAlertsOptions,
} from "../../../src/receptionist/owner_alerts.js";
import {
	raiseSpendCapAlert,
	SPEND_CAP_ALERT_TITLES,
} from "../../../src/services/spend_cap_alerts.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
} from "../../support/hooked_db.js";
import { nextMacrotask } from "../../support/until.js";
import { START } from "./w2_r3_caps_support.js";
import { gate, processWatch } from "./w2_r3c_owner_alerts_support.js";

let raw: HookedDatabase | undefined;
const opened: { open(): void }[] = [];
afterEach(async () => {
	for (const g of opened.splice(0)) g.open();
	if (raw !== undefined) {
		raw.beforeStatement = null;
		raw.beforeTransaction = null;
	}
	await raw?.close();
	raw = undefined;
});

function heldGate() {
	const g = gate();
	opened.push(g);
	return g;
}

async function macrotasks(n: number): Promise<void> {
	for (let i = 0; i < n; i++) await nextMacrotask();
}

/** The alert's four statements, in order, as drizzle sends them. */
const POINTS = {
	try_lock: /pg_try_advisory_xact_lock/i,
	look_up: /^\s*select\b[\s\S]*\bfrom "tasks"/i,
	task_insert: /^\s*insert into "tasks"/i,
	audit_insert: /^\s*insert into "audit_events"/i,
} as const;
type Point = keyof typeof POINTS;

/** Transaction control a driver may send on its own; not a statement of the alert's. */
const TRANSACTION_CONTROL =
	/^\s*(begin|commit|rollback|end|savepoint|release)\b/i;

const TITLE = SPEND_CAP_ALERT_TITLES.withheld;

interface Abandoned {
	/** Every statement the hook saw after the abandonment, transaction control left out. */
	after: string[];
	/** Alert tasks and task_created audit rows in the database once the alert settled. */
	alertTasks: number;
	auditRows: number;
	reached: boolean;
}

/**
 * Starts one withheld-cap alert through a real tracker on a fresh embedded database and
 * abandons it exactly at `point`: the hook on that statement awaits close() (whose bound passes
 * at once), then lets the statement run. Resolves once the alert's own job has settled.
 */
async function abandonAt(point: Point): Promise<Abandoned> {
	raw = await createHookedTestDatabase();
	const db = raw;
	const services = {
		db: db.db,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config: parseBusinessConfig({}),
	};
	const alerts = createOwnerAlerts({ wait: async () => {} });
	let reached = false;
	let abandoned = false;
	const after: string[] = [];
	db.beforeStatement = async (s) => {
		if (abandoned) {
			if (!TRANSACTION_CONTROL.test(s.sql)) after.push(s.sql);
			return;
		}
		if (!reached && s.inTransaction && POINTS[point].test(s.sql)) {
			reached = true;
			await alerts.close(); // the bound passes at once: abandoned at this statement
			abandoned = true;
		}
	};
	const settled = heldGate();
	const started = alerts.start(async (signal: OwnerAlertSignal) => {
		try {
			await raiseSpendCapAlert(
				services,
				{ cap: "withheld", started_at: START },
				signal,
			);
		} catch {
			// abandoned or failed: either way it must have written nothing
		} finally {
			settled.open();
		}
	});
	expect(started).toBe(true);
	await settled.promise;
	db.beforeStatement = null;
	const [tasksRow] = await db.raw(
		"select count(*)::int as n from tasks where title = $1",
		[TITLE],
	);
	const [auditRow] = await db.raw(
		"select count(*)::int as n from audit_events where action = 'task_created' and entity_type = 'task'",
	);
	return {
		after,
		alertTasks: Number(tasksRow?.n),
		auditRows: Number(auditRow?.n),
		reached,
	};
}

describe("CAP-15 (CR3-1) an alert abandoned at any statement of its transaction writes nothing", () => {
	test.each([
		["try_lock", "its advisory try-lock"],
		["look_up", "its look-up of an alert already written"],
		["task_insert", "its task insert"],
		["audit_insert", "its audit insert, the last statement"],
	] as const)(
		"CAP-15 abandoned at %s (%s): after close began, no alert task and no audit row appear; nothing reaches the process",
		async (point, _what) => {
			const watch = processWatch();
			try {
				const result = await abandonAt(point);
				expect(result.reached, "the alert never reached the statement").toBe(
					true,
				);
				expect(
					{ alertTasks: result.alertTasks, auditRows: result.auditRows },
					"an alert abandoned at close was still written",
				).toEqual({ alertTasks: 0, auditRows: 0 });
				await macrotasks(3);
				expect(watch.uncaught).toEqual([]);
				expect(watch.unhandled).toEqual([]);
			} finally {
				watch.stop();
			}
		},
	);
});

describe("CAP-16 (CR3-2) an abandoned alert issues no further statement of its own", () => {
	// Each case abandons the alert exactly at one statement; the check that must stop it is the
	// one before the NEXT statement: before the look-up (N8), before the task insert (N7) and
	// before the audit insert (N6). Each fails on its own when its check is removed.
	test.each([
		["try_lock", "the look-up (N8)"],
		["look_up", "the task insert (N7)"],
		["task_insert", "the audit insert (N6)"],
	] as const)(
		"CAP-16 abandoned at %s: the check before %s stops it; no statement follows",
		async (point, _what) => {
			const result = await abandonAt(point);
			expect(result.reached).toBe(true);
			expect(result.after).toEqual([]);
			expect(result.alertTasks).toBe(0);
		},
	);
});

describe("CAP-16 (CR3-2) the tracker", () => {
	test("CAP-16 start() refuses once close() has begun, while close still waits and after it finished, and the refused job never runs (N1)", async () => {
		const bound = heldGate();
		const alerts = createOwnerAlerts({ wait: () => bound.promise });
		const inFlight = heldGate();
		expect(alerts.start(() => inFlight.promise)).toBe(true);
		const closing = alerts.close();
		let ran = 0;
		const job = async (): Promise<void> => {
			ran += 1;
		};
		// close() has begun and is still waiting for the alert in flight.
		expect(alerts.start(job)).toBe(false);
		expect(alerts.in_flight).toBe(1);
		bound.open();
		await closing;
		expect(alerts.start(job)).toBe(false);
		await macrotasks(3);
		expect(ran).toBe(0);
		expect(alerts.in_flight).toBe(0);
	});

	test("CAP-16 drain() loops until nothing is in flight, an alert started while it waits included (N15)", async () => {
		const alerts = createOwnerAlerts({ wait: () => new Promise(() => {}) });
		const first = heldGate();
		const second = heldGate();
		expect(alerts.start(() => first.promise)).toBe(true);
		let drained = false;
		const draining = alerts.drain().then(() => {
			drained = true;
		});
		// Started while the drain already waits on the first.
		expect(alerts.start(() => second.promise)).toBe(true);
		first.open();
		await macrotasks(5);
		expect(drained, "drain() returned with an alert still in flight").toBe(
			false,
		);
		expect(alerts.in_flight).toBe(1);
		second.open();
		await draining;
		expect(drained).toBe(true);
		expect(alerts.in_flight).toBe(0);
	});
});

describe("CAP-16 (CR3-2) the default close bound (N14)", () => {
	test("CAP-16 the exported default close bound is 5 000 ms, a value a person chose: changing it means editing this test", () => {
		expect(DEFAULT_OWNER_ALERTS_CLOSE_BOUND_MS).toBe(5_000);
	});

	test.each([
		["no bound given", {}],
		["a bound that is not a number (NaN)", { close_bound_ms: Number.NaN }],
		["a negative bound", { close_bound_ms: -1 }],
		["an infinite bound", { close_bound_ms: Number.POSITIVE_INFINITY }],
	] as const)(
		"CAP-16 %s: close() with an alert that never settles waits once, for exactly the default, and completes when that wait ends",
		async (_what, options: Pick<OwnerAlertsOptions, "close_bound_ms">) => {
			const bound = heldGate();
			const waits: number[] = [];
			const alerts = createOwnerAlerts({
				...options,
				wait: (ms) => {
					waits.push(ms);
					return bound.promise;
				},
			});
			let signal: OwnerAlertSignal | undefined;
			expect(
				alerts.start((s) => {
					signal = s;
					return new Promise<void>(() => {});
				}),
			).toBe(true);
			let closed = false;
			const closing = alerts.close().then(() => {
				closed = true;
			});
			await macrotasks(5);
			expect(closed, "close() did not wait for the alert in flight").toBe(
				false,
			);
			expect(waits).toEqual([DEFAULT_OWNER_ALERTS_CLOSE_BOUND_MS]);
			bound.open();
			await closing;
			expect(waits).toEqual([DEFAULT_OWNER_ALERTS_CLOSE_BOUND_MS]);
			expect(signal?.abandoned).toBe(true);
			expect(alerts.in_flight).toBe(0);
		},
	);
});
