// pnpm preflight: every check runs under a bound and fails closed. A check that throws, times out
// or returns no line for one of its ids is reported `fail` or `unknown`, never pass, and never
// ends the run. The timer is injected, so no case depends on how fast this machine is.
import { describe, expect, test } from "vitest";
import {
	type BoundedCheck,
	runBounded,
	type Timers,
} from "../../../../src/services/preflight/bounded.js";
import { result } from "../../../../src/services/preflight/report.js";

/** Timers that fire only when the test says so. */
function manualTimers() {
	const pending: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
	const timers: Timers = {
		set(fn, ms) {
			const entry = { fn, ms, cancelled: false };
			pending.push(entry);
			return () => {
				entry.cancelled = true;
			};
		},
	};
	return {
		timers,
		pending,
		fire() {
			for (const entry of pending) if (!entry.cancelled) entry.fn();
		},
	};
}

const base = {
	ids: ["spool.lock"],
	timeoutMs: 1234,
	unrunnable: "unknown",
} as const;

describe("runBounded", () => {
	test("a check that answers is returned as is, and its timer is cancelled", async () => {
		const t = manualTimers();
		const ok = result("spool.lock", "pass", "no_lock", "No lock.");
		const got = await runBounded({ ...base, run: async () => [ok] }, t.timers);
		expect(got).toEqual([ok]);
		expect(t.pending).toHaveLength(1);
		expect(t.pending[0]?.ms).toBe(1234);
		expect(t.pending[0]?.cancelled).toBe(true);
	});

	test("a synchronous check works too", async () => {
		const ok = result("spool.lock", "warn", "held", "Held.");
		expect(
			await runBounded({ ...base, run: () => [ok] }, manualTimers().timers),
		).toEqual([ok]);
	});

	test("a check that throws is unknown with the error's class, never its message", async () => {
		const check: BoundedCheck = {
			...base,
			run: async () => {
				throw new TypeError("secret-in-message postgres://u:p@host/db");
			},
		};
		const got = await runBounded(check, manualTimers().timers);
		expect(got).toEqual([
			{
				id: "spool.lock",
				status: "unknown",
				code: "check_threw",
				message: "The check could not run: it threw an error.",
				details: { error: "TypeError" },
			},
		]);
		expect(JSON.stringify(got)).not.toContain("secret-in-message");
	});

	test("a check that throws synchronously is caught as well", async () => {
		const got = await runBounded(
			{
				...base,
				run: () => {
					throw new Error("boom");
				},
			},
			manualTimers().timers,
		);
		expect(got[0]?.status).toBe("unknown");
		expect(got[0]?.code).toBe("check_threw");
	});

	test("unrunnable: fail reports a thrown check as fail", async () => {
		const got = await runBounded(
			{
				...base,
				unrunnable: "fail",
				run: async () => {
					throw new Error("boom");
				},
			},
			manualTimers().timers,
		);
		expect(got[0]?.status).toBe("fail");
	});

	test("a check that never answers is cut at its bound, told to stop, and reported", async () => {
		const t = manualTimers();
		let seen: AbortSignal | undefined;
		const never: BoundedCheck = {
			...base,
			run: (signal) => {
				seen = signal;
				return new Promise(() => undefined);
			},
		};
		const running = runBounded(never, t.timers);
		await new Promise((resolve) => setImmediate(resolve));
		expect(seen?.aborted).toBe(false);
		t.fire();
		expect(await running).toEqual([
			{
				id: "spool.lock",
				status: "unknown",
				code: "timed_out",
				message: "The check did not answer within its time limit.",
				details: { limit_ms: 1234 },
			},
		]);
		expect(seen?.aborted).toBe(true);
	});

	test("a check that rejects after its bound passed changes nothing and is not unhandled", async () => {
		const t = manualTimers();
		let reject: (error: Error) => void = () => undefined;
		const late: BoundedCheck = {
			...base,
			run: () =>
				new Promise((_resolve, r) => {
					reject = r;
				}),
		};
		const running = runBounded(late, t.timers);
		t.fire();
		const got = await running;
		reject(new Error("late"));
		await new Promise((resolve) => setImmediate(resolve));
		expect(got[0]?.code).toBe("timed_out");
	});

	test("every id of a check that could not run gets its own line", async () => {
		const got = await runBounded(
			{
				ids: ["config.business", "config.facts", "config.appointments"],
				timeoutMs: 10,
				unrunnable: "fail",
				run: async () => {
					throw new Error("x");
				},
			},
			manualTimers().timers,
		);
		expect(got.map((r) => [r.id, r.status])).toEqual([
			["config.business", "fail"],
			["config.facts", "fail"],
			["config.appointments", "fail"],
		]);
	});

	test("an id the check returned no line for is reported, and a line for another id is dropped", async () => {
		const got = await runBounded(
			{
				ids: ["spool.lock", "spool.breakers"],
				timeoutMs: 10,
				unrunnable: "unknown",
				run: async () => [
					result("spool.lock", "pass", "no_lock", "No lock."),
					result("env.brain", "pass", "stray", "Stray."),
				],
			},
			manualTimers().timers,
		);
		expect(got.map((r) => [r.id, r.status, r.code])).toEqual([
			["spool.lock", "pass", "no_lock"],
			["spool.breakers", "unknown", "no_result"],
		]);
	});

	test("something that is not a list of results is reported, not passed on", async () => {
		const got = await runBounded(
			{
				...base,
				run: async () => undefined as never,
			},
			manualTimers().timers,
		);
		expect(got.map((r) => [r.id, r.status, r.code])).toEqual([
			["spool.lock", "unknown", "no_result"],
		]);
	});
});
