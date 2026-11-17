// Task 15 round 2 (security re-review ER-1), EC-10 at the call session: nothing at the end of a
// call waits without limit on spool input or output. With a spool append that never settles,
// end() still resolves (the capture stays unwritten in the session, for the brain's keeper), and
// a capture retry with such an append still returns. The bound comes from the injected timer
// (`io_timer`, see w2_15r2_support.ts): each append asks it for at most MAX_IO_BOUND_MS, and the
// test fires it. Today end() awaits the append itself, asks no timer, and never resolves: the
// test then fails by its own timeout (300 s here; the test never waits for real time otherwise).
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { collect, type Harness } from "./support.js";
import {
	GatedTimer,
	hold,
	MAX_IO_BOUND_MS,
	openRound2Session,
	settleFiring,
} from "./w2_15r2_support.js";

// A hang guard, never an assertion (D-058): raised from 30000 ms on 2026-11-17 after a load-only timeout.
const HANG_GUARD_MS = 300_000;
const NAME = "Zorbo Testcaller";

let h: Harness | undefined;
let timer = new GatedTimer();
let stuck = hold();
afterEach(async () => {
	timer.fireAll();
	stuck.release();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	timer = new GatedTimer();
	stuck = hold();
});

/** Spool mode with words captured; every later spool append hangs until the test ends. */
async function spooledWithStuckAppend(): Promise<{ appends: () => number }> {
	h = await openRound2Session({ io_timer: timer, is_simulated: false });
	await collect(h.session.greet());
	h.outage.goDown();
	await collect(
		h.session.handleInput({ kind: "speech", text: `my name is ${NAME}` }),
	);
	let appends = 0;
	h.spool.append = async (_record: SpoolRecord) => {
		appends++;
		await stuck.wait;
		throw new Error("released only when the test ends");
	};
	return { appends: () => appends };
}

function expectBoundedByTimer(): void {
	expect(
		timer.requested.length,
		"the bound comes from the injected timer",
	).toBeGreaterThan(0);
	for (const ms of timer.requested) {
		expect(ms).toBeGreaterThan(0);
		expect(ms).toBeLessThanOrEqual(MAX_IO_BOUND_MS);
	}
}

describe("EC-10 (ER-1): the end of a call never waits without limit on the spool", () => {
	test(
		"EC-10a: end() resolves although the spool append never settles; the capture stays unwritten for the keeper",
		async () => {
			const { appends } = await spooledWithStuckAppend();
			const harness = h as Harness;
			const summary = await settleFiring(
				harness.session.end("caller_hangup"),
				timer,
			);
			expect(summary.end_reason).toBe("caller_hangup");
			expect(appends(), "the end tried the spool").toBeGreaterThan(0);
			expectBoundedByTimer();
			expect(
				harness.session.captureUnwritten?.(),
				"the capture goes to the keeper, unwritten",
			).toBe(true);
		},
		HANG_GUARD_MS,
	);

	test(
		"EC-10a2: a capture retry whose append never settles returns false, bounded by the injected timer",
		async () => {
			await spooledWithStuckAppend();
			const harness = h as Harness;
			await settleFiring(harness.session.end("caller_hangup"), timer);
			const before = timer.requested.length;
			const retried = harness.session.retryCapture?.();
			expect(retried, "the session offers a retry").toBeDefined();
			expect(await settleFiring(retried as Promise<boolean>, timer)).toBe(
				false,
			);
			expect(timer.requested.length).toBeGreaterThan(before);
			expectBoundedByTimer();
			expect(harness.session.captureUnwritten?.()).toBe(true);
		},
		HANG_GUARD_MS,
	);
});
