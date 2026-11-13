// Wave 2 task 8 (K-07): one lock per call serialises turns and /spoken reports. A turn is
// refused (undefined) while a turn holds or waits; a report waits behind the running turn.
import { describe, expect, test } from "vitest";
import { CallLock } from "../../../src/http/brain/call_lock.js";

/** Lets every pending promise callback run (several macrotask turns). */
async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

describe("CallLock", () => {
	test("acquireTurn while a turn holds resolves undefined", async () => {
		const lock = new CallLock();
		const release = await lock.acquireTurn();
		expect(release).toBeTypeOf("function");
		expect(await lock.acquireTurn()).toBeUndefined();
		release?.();
		// Once released, a turn can be taken again.
		const again = await lock.acquireTurn();
		expect(again).toBeTypeOf("function");
		again?.();
	});

	test("acquireReport while a turn holds resolves only after the release", async () => {
		const lock = new CallLock();
		const order: string[] = [];
		const releaseTurn = await lock.acquireTurn();
		const report = lock.acquireReport().then((release) => {
			order.push("report acquired");
			return release;
		});
		await settle();
		expect(order).toEqual([]);
		order.push("turn released");
		releaseTurn?.();
		const releaseReport = await report;
		expect(order).toEqual(["turn released", "report acquired"]);
		releaseReport();
	});

	test("a turn requested while a report holds waits", async () => {
		const lock = new CallLock();
		const order: string[] = [];
		const releaseReport = await lock.acquireReport();
		const turn = lock.acquireTurn().then((release) => {
			order.push("turn acquired");
			return release;
		});
		await settle();
		expect(order).toEqual([]);
		// The waiting turn counts as a turn: a second one is refused at once.
		expect(await lock.acquireTurn()).toBeUndefined();
		order.push("report released");
		releaseReport();
		const releaseTurn = await turn;
		expect(order).toEqual(["report released", "turn acquired"]);
		expect(releaseTurn).toBeTypeOf("function");
		releaseTurn?.();
	});

	test("busy is true while the lock is held", async () => {
		const lock = new CallLock();
		expect(lock.busy).toBe(false);
		const releaseTurn = await lock.acquireTurn();
		expect(lock.busy).toBe(true);
		releaseTurn?.();
		expect(lock.busy).toBe(false);
		const releaseReport = await lock.acquireReport();
		expect(lock.busy).toBe(true);
		releaseReport();
		expect(lock.busy).toBe(false);
	});
});
