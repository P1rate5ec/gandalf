// Task 15 round 3, EC-20 (the final security check's test gap; a pin of correct code): the keeper
// of ended calls skips an entry whose try is still running. Call A's first retry is stuck (its
// bound fired, the try itself never settled); at the next due tick A gets no second try (the tick
// asks the timer for nothing on A's behalf and finishes without any timer fired), and call B,
// due at the same tick, is still retried and lands. When A's stuck try finally settles, no second
// try of A was queued behind it. Mutation "the busy check removed": the second tick starts a
// second try of A, which waits on the bound (the tick does not finish unfired) and runs a second
// retry once the first settles.
import { afterEach, describe, expect, test } from "vitest";
import {
	DEFAULT_LATE_INPUT_GRACE_MS,
	EndedCalls,
} from "../../../src/http/brain/ended_calls.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import { nextMacrotask, until } from "../../support/until.js";
import {
	GatedTimer,
	hold,
	settleFiring,
} from "../receptionist/w2_15r2_support.js";

const START_MS = Date.UTC(2030, 0, 7, 15);
const FIRST_DUE_MS = 30_000;
const SECOND_DUE_MS = 60_000;

interface Stand {
	session: CallSession;
	retries: number;
	unwritten: boolean;
}

/** A stand-in session with an unwritten capture; `retry(n)` decides the n-th retry (1-based). */
function stand(retry: (n: number) => Promise<boolean>): Stand {
	const state: Stand = {
		session: undefined as unknown as CallSession,
		retries: 0,
		unwritten: true,
	};
	state.session = {
		captureUnwritten: () => state.unwritten,
		retryCapture: async () => {
			state.retries++;
			const landed = await retry(state.retries);
			if (landed) state.unwritten = false;
			return landed;
		},
	} as unknown as CallSession;
	return state;
}

let timer = new GatedTimer();
const releases: (() => void)[] = [];
afterEach(() => {
	for (const release of releases.splice(0)) release();
	timer.fireAll();
	timer = new GatedTimer();
});

describe("EC-20: the keeper skips an entry whose try is still running", () => {
	test("EC-20 (regression pin): a second tick while A's first try is in flight starts no second try of A, and still serves B", async () => {
		let now = START_MS;
		const keeper = new EndedCalls({
			now: () => now,
			grace_ms: DEFAULT_LATE_INPUT_GRACE_MS,
			io_timer: timer,
		});
		const stuck = hold();
		releases.push(stuck.release);
		const a = stand(async () => {
			await stuck.wait;
			return false;
		});
		const b = stand(async (n) => n >= 2); // the first try fails, the second lands
		keeper.add("00000000-0000-4000-8000-00000000000a", a.session, now, true);
		keeper.add("00000000-0000-4000-8000-00000000000b", b.session, now, true);

		// First due tick: A's try is stuck until its bound fires; B's fails.
		now += FIRST_DUE_MS;
		await settleFiring(keeper.tick(), timer);
		expect([a.retries, b.retries], "precondition: both tried once").toEqual([
			1, 1,
		]);

		// Second due tick, A's try still running: nothing fired.
		now += SECOND_DUE_MS;
		const before = timer.requested.length;
		const state = { done: false };
		void keeper.tick().finally(() => {
			state.done = true;
		});
		await until(
			() => state.done || timer.requested.length >= before + 2 || a.retries > 1,
		);
		expect(state.done, "the tick finished without any timer fired").toBe(true);
		expect(
			timer.requested.length - before,
			"one bound asked for, B's: none for A",
		).toBe(1);
		expect(b.retries, "B was retried").toBe(2);
		expect(b.unwritten, "B's capture landed").toBe(false);

		// A's stuck try settles: nothing was queued behind it.
		stuck.release();
		await nextMacrotask();
		await nextMacrotask();
		expect(a.retries, "A was tried once, never twice at the same time").toBe(1);
	}, 30_000);
});
