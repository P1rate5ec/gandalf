// Sweep C, fix round 1, SCR-4 (review, Low). The events of a call's greeting
// (src/http/brain/greeting_events.ts, moved out of `LiveCalls.start()`) end, on every path, by
// closing the greeting and THEN telling the live calls (`onClosed`: release the call's turn lock,
// stamp the activity time). Two properties had no test:
// - a greeting whose close fails must still reach `onClosed`, or the call's turn lock is held for
//   good; the failure is swallowed there and nowhere else;
// - `onClosed` runs after the greeting has closed, never before: the lock is not free while the
//   greeting's own clean-up (which ends its capture count) is still running.
//
// Hand-made greetings; every wait is for a promise the test settles itself.
import { describe, expect, test } from "vitest";
import { greetingEvents } from "../../../src/http/brain/greeting_events.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";

const event = (text: string): OutputEvent =>
	({ type: "say", text }) as unknown as OutputEvent;

/** A greeting of the given events that records its own clean-up in `steps`. */
function greetingOf(
	events: OutputEvent[],
	steps: string[],
	cleanUp: () => Promise<void> = async () => {},
): AsyncIterator<OutputEvent> {
	async function* greeting(): AsyncGenerator<OutputEvent> {
		try {
			yield* events;
		} finally {
			steps.push("greeting clean-up began");
			await cleanUp();
			steps.push("greeting closed");
		}
	}
	return greeting();
}

/** The helper's events over a greeting whose first event was already read, as `start()` does. */
async function begun(greeting: AsyncIterator<OutputEvent>, steps: string[]) {
	const first = await greeting.next();
	return greetingEvents(first, greeting, () => {
		steps.push("onClosed");
	});
}

describe("SCR-4: a greeting whose close fails still reaches onClosed", () => {
	test("the close rejects: onClosed runs once and the consumer's close does not fail", async () => {
		const steps: string[] = [];
		const greeting = greetingOf([event("one"), event("two")], steps, () =>
			Promise.reject(new Error("the greeting's clean-up failed")),
		);
		const events = await begun(greeting, steps);
		await events.next();
		await expect(events.return(undefined)).resolves.toEqual({
			done: true,
			value: undefined,
		});
		expect(steps).toEqual(["greeting clean-up began", "onClosed"]);
	});

	test("the close throws at once (not a promise): onClosed still runs once", async () => {
		const steps: string[] = [];
		const greeting: AsyncIterator<OutputEvent> = {
			next: async () => ({ done: false, value: event("again") }),
			return: () => {
				throw new Error("return threw");
			},
		};
		const events = await begun(greeting, steps);
		await events.next();
		await expect(events.return(undefined)).resolves.toMatchObject({
			done: true,
		});
		expect(steps).toEqual(["onClosed"]);
	});

	test("a greeting with no way to close it: onClosed still runs once", async () => {
		const steps: string[] = [];
		const greeting: AsyncIterator<OutputEvent> = {
			next: async () => ({ done: false, value: event("again") }),
		};
		const events = await begun(greeting, steps);
		await events.next();
		await events.return(undefined);
		expect(steps).toEqual(["onClosed"]);
	});

	test("the greeting fails midway: the consumer gets that failure, and onClosed runs once", async () => {
		const steps: string[] = [];
		const failure = new Error("the greeting failed");
		let reads = 0;
		const greeting: AsyncIterator<OutputEvent> = {
			next: async () => {
				if (reads++ > 0) throw failure;
				return { done: false, value: event("one") };
			},
			return: async () => {
				steps.push("greeting closed");
				return { done: true, value: undefined };
			},
		};
		const events = await begun(greeting, steps);
		await events.next();
		await expect(events.next()).rejects.toBe(failure);
		expect(steps).toEqual(["greeting closed", "onClosed"]);
	});
});

describe("SCR-4: onClosed runs after the greeting has closed", () => {
	test("closed early: the greeting's clean-up finishes before onClosed, however long it takes", async () => {
		const steps: string[] = [];
		let finish: () => void = () => {};
		const cleaning = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const greeting = greetingOf(
			[event("one"), event("two")],
			steps,
			() => cleaning,
		);
		const events = await begun(greeting, steps);
		await events.next();
		const closing = events.return(undefined);
		// Every callback already queued runs; the clean-up is still held by the test.
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(steps, "onClosed has not run while the clean-up is held").toEqual([
			"greeting clean-up began",
		]);
		finish();
		await closing;
		expect(steps).toEqual([
			"greeting clean-up began",
			"greeting closed",
			"onClosed",
		]);
	});

	test("read to its end: every event in order, then the greeting closed, then onClosed once", async () => {
		const steps: string[] = [];
		const all = [event("one"), event("two"), event("three")];
		const events = await begun(greetingOf(all, steps), steps);
		const seen: OutputEvent[] = [];
		for await (const item of events) seen.push(item);
		expect(seen).toEqual(all);
		expect(steps).toEqual([
			"greeting clean-up began",
			"greeting closed",
			"onClosed",
		]);
		// Closing it again does nothing more.
		await events.return(undefined);
		expect(steps.filter((step) => step === "onClosed")).toHaveLength(1);
	});

	test("a greeting already finished at its first read: no event, onClosed once", async () => {
		const steps: string[] = [];
		const events = await begun(greetingOf([], steps), steps);
		expect(await events.next()).toEqual({ done: true, value: undefined });
		expect(steps.at(-1)).toBe("onClosed");
		expect(steps.filter((step) => step === "onClosed")).toHaveLength(1);
	});
});
