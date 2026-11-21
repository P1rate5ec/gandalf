// Sweep C, SBD-3 (the sweep B round-2 check, Low): one path of the capture-work counter had no
// test. `CaptureWork.track` (src/http/brain/capture_work.ts) counts a promise until it settles;
// a tracked promise that REJECTS must end its count like one that resolves, or the brain's
// shutdown would wait its whole bound and keep the spool's start-up lock for the life of the
// process. The code is correct (`work.then(end, end)`); these are the pins.
//
// Ordering is by promises the test settles itself and by one macrotask turn (which runs every
// promise callback already queued); nothing waits for an amount of time.
import { describe, expect, test } from "vitest";
import {
	CaptureWork,
	watchSession,
} from "../../../src/http/brain/capture_work.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import { nextMacrotask } from "../../support/until.js";

/** A promise the test rejects or resolves itself. */
function pending<T>(): {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
} {
	let resolve: (value: T) => void = () => {};
	let reject: (error: unknown) => void = () => {};
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** Whether `quiet()` has resolved, read after the test lets queued callbacks run. */
function watchQuiet(work: CaptureWork): { resolved: boolean } {
	const state = { resolved: false };
	void work.quiet().then(() => {
		state.resolved = true;
	});
	return state;
}

describe("SBD-3: a tracked promise that rejects ends its count", () => {
	test("busy() is true while it is pending and false once it has rejected; quiet() resolves", async () => {
		const work = new CaptureWork();
		const failing = pending<void>();
		const tracked = work.track(failing.promise);
		expect(tracked, "track returns the promise unchanged").toBe(
			failing.promise,
		);
		expect(work.busy()).toBe(true);
		const quiet = watchQuiet(work);
		await nextMacrotask();
		expect(quiet.resolved, "still pending: not quiet").toBe(false);

		const failure = new Error("the tracked work failed");
		failing.reject(failure);
		await expect(tracked, "the caller still gets the rejection").rejects.toBe(
			failure,
		);
		await nextMacrotask();
		expect(work.busy()).toBe(false);
		expect(quiet.resolved).toBe(true);
		await expect(work.quiet()).resolves.toBeUndefined();
	});

	test("a promise already rejected when it is tracked ends its count", async () => {
		const work = new CaptureWork();
		const failure = new Error("failed before it was tracked");
		const rejected = Promise.reject(failure);
		const tracked = work.track(rejected);
		expect(work.busy(), "counted until its callback runs").toBe(true);
		await expect(tracked).rejects.toBe(failure);
		await nextMacrotask();
		expect(work.busy()).toBe(false);
		await expect(work.quiet()).resolves.toBeUndefined();
	});

	test("one rejects while another is pending: busy until the other settles, and the count never goes below zero", async () => {
		const work = new CaptureWork();
		const failing = pending<void>();
		const other = pending<void>();
		const first = work.track(failing.promise);
		void work.track(other.promise);
		const quiet = watchQuiet(work);

		failing.reject(new Error("the first failed"));
		await expect(first).rejects.toThrow("the first failed");
		await nextMacrotask();
		expect(work.busy(), "the other is still outstanding").toBe(true);
		expect(quiet.resolved).toBe(false);

		other.resolve();
		await nextMacrotask();
		expect(work.busy()).toBe(false);
		expect(quiet.resolved).toBe(true);

		// A count that went below zero would hide the next piece of work.
		const end = work.begin();
		expect(work.busy()).toBe(true);
		end();
		expect(work.busy()).toBe(false);
	});

	test("every waiter of quiet() is woken once when the last tracked promise rejects", async () => {
		const work = new CaptureWork();
		const failing = pending<void>();
		const tracked = work.track(failing.promise);
		let woken = 0;
		for (let i = 0; i < 3; i++)
			void work.quiet().then(() => {
				woken++;
			});
		failing.reject(new Error("failed"));
		await expect(tracked).rejects.toThrow("failed");
		await nextMacrotask();
		expect(woken).toBe(3);
	});
});

describe("SBD-3: a watched session's work that fails ends its count", () => {
	const failure = new Error("the session's work failed");

	/** A stand-in session whose promise-returning work fails as `how` says. */
	function failingSession(how: "rejects" | "throws"): CallSession {
		const fail = (): Promise<never> => {
			if (how === "throws") throw failure;
			return Promise.reject(failure);
		};
		return {
			callId: "00000000-0000-4000-8000-00000000000c",
			noteSpoken: fail,
			applySpokenReport: fail,
			auditDroppedReport: fail,
			end: fail,
			retryCapture: fail,
		} as unknown as CallSession;
	}

	const SPOKEN = { text: "Hello.", was_interrupted: false };
	const calls: [string, (session: CallSession) => Promise<unknown>][] = [
		["end", (s) => s.end("internal_failure")],
		["noteSpoken", (s) => s.noteSpoken("turn-1", SPOKEN)],
		["applySpokenReport", (s) => s.applySpokenReport("turn-1", SPOKEN)],
		["auditDroppedReport", (s) => s.auditDroppedReport("unknown_turn")],
		["retryCapture", (s) => s.retryCapture?.() ?? Promise.resolve(false)],
	];

	describe.each(["rejects", "throws"] as const)("work that %s", (how) => {
		test.each(calls)(
			"%s: the failure reaches the caller as a rejection and busy() ends false",
			async (_name, call) => {
				const work = new CaptureWork();
				const watched = watchSession(failingSession(how), work);
				const outcome = call(watched);
				expect(work.busy(), "counted from the moment it starts").toBe(true);
				await expect(outcome).rejects.toBe(failure);
				await nextMacrotask();
				expect(work.busy()).toBe(false);
				await expect(work.quiet()).resolves.toBeUndefined();
			},
		);
	});
});
