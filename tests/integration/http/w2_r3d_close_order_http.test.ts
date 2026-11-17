// D-030 sweep, CAP-16 (CR3-2, N12): the brain app's close ends the live calls BEFORE it closes the
// owner alerts. A capped call whose greeting reaches the cap decision while the live calls are
// still being ended gets its alert TRACKED (start accepted) and written: close then waits for it
// (here the bound never runs out, so close completes on the drain). It is not refused.
//
// Ordering is by explicit gates: call A is live; call B's greeting is held at its cap count; at
// close, A's ending is held at its first database step; B is released and reaches its decision
// while A is still ending; then A is released.
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import type { BrainAppDeps } from "../../../src/http/brain/app.js";
import {
	createOwnerAlerts,
	type OwnerAlerts,
} from "../../../src/receptionist/owner_alerts.js";
import { SPEND_CAP_ALERT_TITLES } from "../../../src/services/spend_cap_alerts.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
} from "../../support/hooked_db.js";
import { until } from "../../support/until.js";
import {
	type Gate,
	gate,
	processWatch,
} from "../../unit/receptionist/w2_r3c_owner_alerts_support.js";
import { START, type TestDeps } from "../services/support.js";
import {
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

let fixture: BrainFixture | undefined;
let hooked: HookedDatabase | undefined;
const gates: Gate[] = [];
afterEach(async () => {
	for (const g of gates.splice(0)) g.open();
	if (hooked !== undefined) {
		hooked.beforeStatement = null;
		hooked.beforeTransaction = null;
	}
	await fixture?.close();
	fixture = undefined;
	await hooked?.close();
	hooked = undefined;
});

function tracked(): Gate {
	const g = gate();
	gates.push(g);
	return g;
}

describe("CAP-16 (CR3-2) the brain app ends the live calls before it closes the owner alerts (N12)", () => {
	test("CAP-16 a capped call that reaches its cap decision while close is still ending the live calls gets its alert tracked, and close waits for it to be written", async () => {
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
		const events: string[] = [];
		const bound = tracked(); // never opened in the test: close completes on the drain alone
		const real = createOwnerAlerts({
			close_bound_ms: 9_000,
			wait: () => bound.promise,
		});
		const alerts: OwnerAlerts = {
			get in_flight() {
				return real.in_flight;
			},
			drain: () => real.drain(),
			close: () => {
				events.push("alerts.close");
				return real.close();
			},
			start: (job) => {
				const started = real.start(job);
				events.push(`alerts.start:${started}`);
				return started;
			},
		};
		fixture = await createBrainFixture({ services });
		const app = fixture.build({
			owner_alerts: alerts,
		} as Partial<BrainAppDeps>);
		await app.ready();

		// A: live, on the model path (the first call from the number).
		const a = await startCall(app, "pc-a");
		expect(a.res.statusCode).toBe(200);

		// B: the second call from the number; its greeting is held at the cap count.
		const countGate = tracked();
		let countReached = false;
		let closing = false;
		const endGate = tracked();
		let endHeld = false;
		const holdTheEnding = async (): Promise<void> => {
			if (!closing || endHeld) return;
			endHeld = true;
			events.push("live call ending: held");
			await endGate.promise;
		};
		db.beforeStatement = async (s) => {
			if (!countReached && /count\(\*\) filter/i.test(s.sql)) {
				countReached = true;
				await countGate.promise;
				return;
			}
			if (!s.inTransaction) await holdTheEnding();
		};
		db.beforeTransaction = () => holdTheEnding();
		const b = startCall(app, "pc-b");
		await until(() => countReached);

		const watch = processWatch();
		try {
			closing = true;
			let closed = false;
			const closingApp = app.close().then(() => {
				closed = true;
			});
			await until(() => endHeld || closed);
			expect(
				events,
				"the alerts were closed before the live calls were ended",
			).toEqual(["live call ending: held"]);

			// B reaches its cap decision while A is still being ended.
			countGate.open();
			await until(() => events.some((e) => e.startsWith("alerts.start")));
			const bCall = await b;
			expect(bCall.res.statusCode).toBe(200);

			endGate.open();
			await closingApp;
			expect(events).toEqual([
				"live call ending: held",
				"alerts.start:true",
				"alerts.close",
			]);
			expect(alerts.in_flight).toBe(0);
			const written = await db.raw(
				"select count(*)::int as n from tasks where title = $1",
				[SPEND_CAP_ALERT_TITLES.per_number],
			);
			expect(written[0]?.n).toBe(1);
			expect(watch.uncaught).toEqual([]);
			expect(watch.unhandled).toEqual([]);
		} finally {
			watch.stop();
		}
	});
});
