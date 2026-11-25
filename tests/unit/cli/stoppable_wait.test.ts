// F-02, Task 6: the wait a signal can end. Fake timers: no real minute is waited.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stoppableWait } from "../../../src/cli/stoppable_wait.js";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});
const watch = (work: Promise<boolean>) => {
	const seen: { value?: boolean } = {};
	void work.then((value) => {
		seen.value = value;
	});
	return seen;
};
const settle = () => vi.advanceTimersByTimeAsync(0);

test("it waits its time out and says go on", async () => {
	const { wait, stopped } = stoppableWait();
	const seen = watch(wait(60_000));
	await vi.advanceTimersByTimeAsync(59_999);
	expect(seen.value).toBeUndefined();
	await vi.advanceTimersByTimeAsync(1);
	expect(seen.value).toBe(true);
	expect(stopped()).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});

// Catches: a stop that is heard only when the ten minutes of a back-off are over, or a timer left
// behind that keeps the process alive after it.
test("stop ends a wait at once and leaves no timer", async () => {
	const { wait, stopped, stop } = stoppableWait();
	const seen = watch(wait(600_000));
	await vi.advanceTimersByTimeAsync(1_000);
	stop();
	await settle();
	expect(seen.value).toBe(false);
	expect(stopped()).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

// A signal in the middle of a pass comes when no wait is on. Catches: one that is forgotten.
test("a wait after stop is over before it begins", async () => {
	const { wait, stopped, stop } = stoppableWait();
	stop();
	expect(stopped()).toBe(true);
	const seen = watch(wait(60_000));
	await settle();
	expect(seen.value).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});

test("a second signal, and one after a wait that is over, are harmless", async () => {
	const { wait, stop } = stoppableWait();
	const first = watch(wait(60_000));
	await vi.advanceTimersByTimeAsync(60_000);
	const second = watch(wait(60_000));
	stop();
	stop();
	await settle();
	expect([first.value, second.value]).toEqual([true, false]);
	expect(vi.getTimerCount()).toBe(0);
});

test("each has its own stop", () => {
	const one = stoppableWait();
	const other = stoppableWait();
	one.stop();
	expect([one.stopped(), other.stopped()]).toEqual([true, false]);
});
