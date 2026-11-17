// D-030 round 3 (re-review of round 2, item 4): through the brain app. A capped call's /end
// answers while its owner alert is still in flight, and the app's close drains the alerts with
// a bound: with an alert that never settles, close completes once the bound runs out (an
// injected wait, no real timer), and the abandoned alert writes nothing to the database after.
// The seam: BrainAppDeps.owner_alerts (tests/unit/receptionist/w2_r3c_owner_alerts_support.ts).
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import type { BrainAppDeps } from "../../../src/http/brain/app.js";
import { SPEND_CAP_ALERT_TITLES } from "../../../src/services/spend_cap_alerts.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
	type Statement,
} from "../../support/hooked_db.js";
import { nextMacrotask, until } from "../../support/until.js";
import {
	type Gate,
	gate,
	processWatch,
	requireOwnerAlerts,
	withOwnerAlerts,
} from "../../unit/receptionist/w2_r3c_owner_alerts_support.js";
import { START, type TestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

let fixture: BrainFixture | undefined;
let hooked: HookedDatabase | undefined;
let held: Gate | undefined;
afterEach(async () => {
	held?.open();
	held = undefined;
	if (hooked !== undefined) {
		hooked.beforeStatement = null;
		hooked.beforeTransaction = null;
	}
	await fixture?.close();
	fixture = undefined;
	await hooked?.close();
	hooked = undefined;
});

const GREETING_CAPPED = [
	"You're speaking with an automated AI assistant.",
	"Thanks for calling.",
	"I can take a message so the team can call you back.",
	"Could I have your name, please?",
];

async function macrotasks(n: number): Promise<void> {
	for (let i = 0; i < n; i++) await nextMacrotask();
}

describe("CAP-13 (item 4) the brain app's close drains the owner alerts with a bound", () => {
	test("CAP-13 /end of a capped call answers while its alert is held; app close waits for it up to the bound, completes when the bound runs out, and the abandoned alert writes nothing afterwards", async () => {
		const { createOwnerAlerts } = await requireOwnerAlerts();
		hooked = await createHookedTestDatabase();
		const db = hooked;
		const services: TestDeps = {
			db: db.db,
			clock: new ManualClock(START),
			ids: new SequentialIdGenerator(),
			config: parseBusinessConfig({
				limits: { max_calls_per_number_per_day: 1 },
			}),
			close: async () => {},
		};
		const bound = gate();
		const waits: number[] = [];
		const alerts = createOwnerAlerts({
			close_bound_ms: 9_000,
			wait: (ms) => {
				waits.push(ms);
				return bound.promise;
			},
		});
		fixture = await createBrainFixture({ services });
		const app = fixture.build(
			withOwnerAlerts({}, alerts) as Partial<BrainAppDeps>,
		);
		await app.ready();

		const first = await startCall(app, "pc-1");
		expect(first.res.statusCode).toBe(200);
		const endFirst = await app.inject({
			method: "POST",
			url: `/v1/calls/${first.callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		expect(endFirst.statusCode).toBe(200);

		// The second call from the number is capped; its alert is held before its transaction.
		held = gate();
		const alertGate = held;
		let armed = false;
		let reached = false;
		db.beforeStatement = (s) => {
			if (/count\(\*\) filter/i.test(s.sql)) armed = true;
		};
		db.beforeTransaction = () => {
			if (!armed) return;
			armed = false;
			reached = true;
			return alertGate.promise;
		};
		const second = await startCall(app, "pc-2");
		expect(
			second.lines.filter((l) => l.type === "say").map((l) => l.text),
		).toEqual(GREETING_CAPPED);
		await until(() => reached);
		const endSecond = await app.inject({
			method: "POST",
			url: `/v1/calls/${second.callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		expect(endSecond.statusCode).toBe(200);
		expect(alertGate.opened).toBe(false);
		expect(alerts.in_flight).toBe(1);

		const watch = processWatch();
		try {
			let closed = false;
			const closing = app.close().then(() => {
				closed = true;
			});
			await until(() => waits.length > 0 || closed);
			await macrotasks(10);
			expect(closed, "app close did not wait for the alert in flight").toBe(
				false,
			);
			expect(waits).toEqual([9_000]);
			bound.open();
			await closing;
			expect(alertGate.opened).toBe(false);

			const after: Statement[] = [];
			db.beforeStatement = (s) => {
				after.push(s);
			};
			alertGate.open();
			await macrotasks(5);
			await db.raw("select 1");
			await macrotasks(5);
			expect(
				after
					.map((s) => s.sql)
					.filter((q) => /insert into "(tasks|audit_events)"/i.test(q)),
			).toEqual([]);
			const alertsWritten = await db.raw(
				"select count(*)::int as n from tasks where title = $1",
				[SPEND_CAP_ALERT_TITLES.per_number],
			);
			expect(alertsWritten[0]?.n).toBe(0);
			expect(watch.uncaught).toEqual([]);
			expect(watch.unhandled).toEqual([]);
		} finally {
			watch.stop();
		}
	});
});
