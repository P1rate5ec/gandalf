// Sweep SB-1: the brain app's close path releases its spool directory's start-up lock, LAST:
// after the live calls have ended and the owner alerts were closed, so no spool write of this
// process can follow the release. Without a lock (tests, the simulator) close is as before.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	START_LOCK_FILE,
	takeSpoolStartLock,
} from "../../../src/adapters/spool/start_lock.js";
import {
	createOwnerAlerts,
	type OwnerAlerts,
} from "../../../src/receptionist/owner_alerts.js";
import { type BrainFixture, createBrainFixture } from "./brain_support.js";

let fixture: BrainFixture | undefined;
afterEach(async () => {
	await fixture?.close();
	fixture = undefined;
});

describe("SB-1 the brain app's close releases the spool start-up lock", () => {
	test("SB-1 close releases the lock after the owner alerts are closed; the lock file is gone", async () => {
		fixture = await createBrainFixture();
		const taken = await takeSpoolStartLock(fixture.spoolDir);
		if (taken.status !== "held") throw new Error("lock not taken");
		const order: string[] = [];
		const real = createOwnerAlerts({ wait: async () => {} });
		const owner_alerts: OwnerAlerts = {
			get in_flight() {
				return real.in_flight;
			},
			start: (job) => real.start(job),
			drain: () => real.drain(),
			close: async () => {
				order.push("owner_alerts_closed");
				await real.close();
			},
		};
		const spool_lock = {
			release: async () => {
				order.push("released");
				await taken.lock.release();
			},
		};
		const app = fixture.build({ owner_alerts, spool_lock });
		await app.ready();
		expect(existsSync(join(fixture.spoolDir, START_LOCK_FILE))).toBe(true);
		await app.close();
		expect(order).toEqual(["owner_alerts_closed", "released"]);
		expect(existsSync(join(fixture.spoolDir, START_LOCK_FILE))).toBe(false);
	});

	test("SB-1 an app built without a lock closes as before", async () => {
		fixture = await createBrainFixture();
		const app = fixture.build();
		await app.ready();
		await app.close();
		expect(existsSync(join(fixture.spoolDir, START_LOCK_FILE))).toBe(false);
	});
});
