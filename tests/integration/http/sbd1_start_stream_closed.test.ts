// Sweep C, SBD-1 (the sweep B round-2 check, Low): a call-start stream that is closed before it
// is read to its end left the capture count above zero for the life of the process, so every
// later shutdown waited its whole bound and kept the spool's start-up lock (brain.lock).
//
// Mechanism: `LiveCalls.start()` (src/http/brain/live_calls.ts) drives the counted greeting by
// hand (`greeting.next()`), and the `finally` of its `events()` never closed that greeting. When
// the response stream is closed first, src/http/brain/ndjson.ts calls `events.return()`; only the
// outer `finally` ran, and the counted greeting (capture_work.ts `counted`) stayed suspended at a
// `yield` with its count still up.
//
// The route always reads the first event before it builds the stream (`ndjsonStream` awaits
// `events.next()`), so these tests do too. A generator closed before its first `next()` never runs
// its body or its `finally` at all; no route does that, and it is not what this item fixes.
//
// In process, with the real live calls, a real session on an embedded database and the real
// NDJSON stream. Every wait is for a promise the code under test settles (the stream's `onDone`
// hook, which runs after `events.return()` has finished); nothing waits for an amount of time.
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { CaptureWork } from "../../../src/http/brain/capture_work.js";
import { LiveCalls } from "../../../src/http/brain/live_calls.js";
import { ndjsonStream } from "../../../src/http/brain/ndjson.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { loadLexicon, MemorySpool } from "../../unit/receptionist/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

let deps: TestDeps | undefined;
let live: LiveCalls | undefined;
afterEach(async () => {
	await live?.endAll("internal_failure");
	live = undefined;
	await deps?.close();
	deps = undefined;
});

/** The real live calls over an embedded database; the greeting needs no model call. */
async function liveCalls(): Promise<{ calls: LiveCalls; work: CaptureWork }> {
	deps = await createTestDeps();
	const work = new CaptureWork();
	live = new LiveCalls({
		services: deps,
		llm: new ScriptedLlmClient([]),
		registry: createPublicToolRegistry(),
		lexicon: loadLexicon(),
		spool: new MemorySpool(),
		monotonic_ms: () => performance.now(),
		llm_timeout_ms: 2_000,
		reply_judge: new ScriptedReplyJudge([]),
		reply_judge_timeout_ms: 1_500,
		capture_work: work,
	});
	return { calls: live, work };
}

async function start(
	calls: LiveCalls,
	provider_call_id: string,
): Promise<{ call_id: string; events: AsyncGenerator<OutputEvent> }> {
	const started = await calls.start({
		provider: "testvoice",
		provider_call_id,
		from_e164: "+14165550123",
		to_e164: null,
	});
	if (started.resumed) throw new Error("expected a new call");
	return started;
}

/** The start's events as the route streams them; `done` settles when the stream let go of them. */
async function streamOf(events: AsyncGenerator<OutputEvent>) {
	let markDone: () => void = () => {};
	const done = new Promise<void>((resolve) => {
		markDone = resolve;
	});
	const errors: unknown[] = [];
	const stream = await ndjsonStream(() => [], events, {
		onError: (error) => void errors.push(error),
		onDone: markDone,
	});
	return { stream, done, errors };
}

describe("SBD-1: a call-start stream closed early ends the greeting's capture count", () => {
	test("the response stream is destroyed before it is read (the reviewer's reproduction): busy() ends false", async () => {
		const { calls, work } = await liveCalls();
		const { events } = await start(calls, "pc-destroyed-unread");
		const { stream, done, errors } = await streamOf(events);
		expect(work.busy()).toBe(true);
		stream.destroy();
		await done;
		expect(work.busy()).toBe(false);
		expect(errors).toEqual([]);
	});

	test("the events are closed after the first one was read: busy() ends false", async () => {
		const { calls, work } = await liveCalls();
		const { events } = await start(calls, "pc-closed-midway");
		const first = await events.next();
		expect(first.done).toBe(false);
		await events.return(undefined);
		expect(work.busy()).toBe(false);
	});

	test("after an early close the call still takes a turn's lock and ends: the count returns to zero", async () => {
		const { calls, work } = await liveCalls();
		const { call_id, events } = await start(calls, "pc-closed-then-ended");
		const { stream, done } = await streamOf(events);
		stream.destroy();
		await done;
		expect(work.busy()).toBe(false);
		// The greeting's turn lock was released: ending the call does not wait behind it.
		await calls.end(call_id, "caller_hangup");
		await work.quiet();
		expect(work.busy()).toBe(false);
		expect(calls.activeCount()).toBe(0);
	});

	test("control: a start stream read to its end leaves busy() false, with the greeting's lines", async () => {
		const { calls, work } = await liveCalls();
		const { events } = await start(calls, "pc-read");
		const { stream, done, errors } = await streamOf(events);
		let body = "";
		for await (const chunk of stream) body += String(chunk);
		await done;
		expect(
			body.split("\n").filter((line) => line !== "").length,
		).toBeGreaterThan(0);
		expect(work.busy()).toBe(false);
		expect(errors).toEqual([]);
	});
});
