// biome-ignore-all lint/suspicious/noThenProperty: the ReplyStep and ReplyJudgeStep shapes (`then`) are fixed by the brief
/**
 * The reply judge's scripted stand-in, used by session tests and the simulator.
 * Amendment K3: { fail } is provider_error, an out-of-set { answer } is bad_answer,
 * { hang } and an aborted delay are aborted; a success has no failure_kind property.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ReplyJudgement } from "../../../src/adapters/reply_judge/port.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";

const INPUT = { read_back: "Tuesday at ten. Is that right?", reply: "hmm" };
const failedAs = (failure_kind: string) => ({
	verdict: "unclear",
	failed: true,
	failure_kind,
});
const live = () => new AbortController().signal;

// The delays and the hang are driven on fake timers: the adapter waits with setTimeout, so the
// test moves the clock and asserts what is settled at each instant, never elapsed wall time.
afterEach(() => {
	vi.useRealTimers();
});

/** A judgement whose settling the test can observe without awaiting it. */
function observed(pending: Promise<ReplyJudgement>) {
	const state: { settled: boolean; value?: ReplyJudgement } = {
		settled: false,
	};
	const done = pending.then((value) => {
		state.settled = true;
		state.value = value;
		return value;
	});
	return { state, done };
}

describe("ScriptedReplyJudge", () => {
	test("a verdict step gives that verdict, not failed", async () => {
		const j = new ScriptedReplyJudge([
			"agreed",
			"declined",
			"changed",
			"unclear",
		]);
		const out: ReplyJudgement[] = [];
		for (let i = 0; i < 4; i++) out.push(await j.judge(INPUT, live()));
		for (const r of out) expect(Object.hasOwn(r, "failure_kind")).toBe(false);
		expect(out).toEqual([
			{ verdict: "agreed", failed: false },
			{ verdict: "declined", failed: false },
			{ verdict: "changed", failed: false },
			{ verdict: "unclear", failed: false },
		]);
	});

	test("an answer step goes through parseReplyVerdict", async () => {
		const j = new ScriptedReplyJudge([
			{ answer: " Changed. " },
			{ answer: "AGREED!" },
		]);
		expect(await j.judge(INPUT, live())).toStrictEqual({
			verdict: "changed",
			failed: false,
		});
		expect(await j.judge(INPUT, live())).toStrictEqual({
			verdict: "agreed",
			failed: false,
		});
	});

	test.each(["PROBABLY", "yes", "", "agreed declined", "I think agreed"])(
		"an out-of-set answer %j is unclear and failed (bad_answer)",
		async (answer) => {
			const j = new ScriptedReplyJudge([{ answer }]);
			expect(await j.judge(INPUT, live())).toEqual(failedAs("bad_answer"));
		},
	);

	test("a fail step is unclear and failed (provider_error)", async () => {
		const j = new ScriptedReplyJudge([{ fail: true }]);
		expect(await j.judge(INPUT, live())).toEqual(failedAs("provider_error"));
	});

	test("a throw step rejects (a contract violation the session must survive)", async () => {
		const j = new ScriptedReplyJudge([{ throw: true }]);
		await expect((async () => j.judge(INPUT, live()))()).rejects.toThrow();
	});

	test("a hang step settles only when the signal aborts, as unclear and failed (aborted)", async () => {
		vi.useFakeTimers();
		const j = new ScriptedReplyJudge([{ hang: true }]);
		const controller = new AbortController();
		const judged = observed(j.judge(INPUT, controller.signal));
		// A whole simulated hour: a hang has no timer of its own and is still waiting.
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(judged.state.settled).toBe(false);
		controller.abort();
		await expect(judged.done).resolves.toEqual(failedAs("aborted"));
	});

	test("a hang step with a signal already aborted is unclear and failed (aborted)", async () => {
		const j = new ScriptedReplyJudge([{ hang: true }]);
		const controller = new AbortController();
		controller.abort();
		await expect(j.judge(INPUT, controller.signal)).resolves.toEqual(
			failedAs("aborted"),
		);
	});

	test("a delay step aborted during its wait is unclear and failed (aborted)", async () => {
		vi.useFakeTimers();
		const j = new ScriptedReplyJudge([{ delay_ms: 5000, then: "agreed" }]);
		const controller = new AbortController();
		const judged = observed(j.judge(INPUT, controller.signal));
		await vi.advanceTimersByTimeAsync(30);
		expect(judged.state.settled).toBe(false);
		controller.abort();
		// Settled by the abort alone, 4970 ms before the delay would have ended, and its
		// timer is cleared rather than left to fire.
		await expect(judged.done).resolves.toEqual(failedAs("aborted"));
		expect(vi.getTimerCount()).toBe(0);
	});

	test("a delay step waits, then gives its inner step", async () => {
		vi.useFakeTimers();
		const j = new ScriptedReplyJudge([
			{ delay_ms: 60, then: "changed" },
			{ delay_ms: 10, then: { fail: true } },
			{ delay_ms: 10, then: { delay_ms: 10, then: { answer: "declined." } } },
		]);
		const first = observed(j.judge(INPUT, live()));
		await vi.advanceTimersByTimeAsync(59);
		expect(first.state.settled).toBe(false); // not a millisecond early
		await vi.advanceTimersByTimeAsync(1);
		expect(first.state).toEqual({
			settled: true,
			value: { verdict: "changed", failed: false },
		});
		const second = observed(j.judge(INPUT, live()));
		await vi.advanceTimersByTimeAsync(9);
		expect(second.state.settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(second.state.value).toEqual(failedAs("provider_error"));
		// Nested delays add up: 10 then 10.
		const third = observed(j.judge(INPUT, live()));
		await vi.advanceTimersByTimeAsync(19);
		expect(third.state.settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(third.state.value).toEqual({ verdict: "declined", failed: false });
	});

	test("requests records each input in order; remaining() counts the steps left", async () => {
		const j = new ScriptedReplyJudge(["agreed", { fail: true }, "unclear"]);
		expect(j.remaining()).toBe(3);
		expect(j.requests).toEqual([]);
		await j.judge({ read_back: "A", reply: "first" }, live());
		expect(j.remaining()).toBe(2);
		await j.judge({ read_back: "B", reply: "second" }, live());
		expect(j.remaining()).toBe(1);
		expect(j.requests).toEqual([
			{ read_back: "A", reply: "first" },
			{ read_back: "B", reply: "second" },
		]);
	});

	test('an exhausted queue throws "reply judge script ran out"', async () => {
		const empty = new ScriptedReplyJudge([]);
		expect(empty.remaining()).toBe(0);
		await expect((async () => empty.judge(INPUT, live()))()).rejects.toThrow(
			"reply judge script ran out",
		);
		const one = new ScriptedReplyJudge(["agreed"]);
		await one.judge(INPUT, live());
		expect(one.remaining()).toBe(0);
		await expect((async () => one.judge(INPUT, live()))()).rejects.toThrow(
			"reply judge script ran out",
		);
	});
});
