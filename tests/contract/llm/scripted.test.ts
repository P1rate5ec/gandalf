import { afterEach, describe, expect, test, vi } from "vitest";
import {
	LlmError,
	type LlmEvent,
	type LlmRequest,
} from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";

const request: LlmRequest = {
	system: "sys",
	messages: [{ role: "user", text: "hello" }],
	tools: [],
	max_output_tokens: 100,
};

async function collect(iterable: AsyncIterable<LlmEvent>): Promise<LlmEvent[]> {
	const out: LlmEvent[] = [];
	for await (const event of iterable) out.push(event);
	return out;
}

// The delay steps are driven on fake timers (the client waits with setTimeout): the test moves
// the clock and asserts what is settled at each instant, never elapsed wall time.
afterEach(() => {
	vi.useRealTimers();
});

describe("ScriptedLlmClient", () => {
	test("events step is replayed and done is appended when missing", async () => {
		const client = new ScriptedLlmClient([
			{ events: [{ type: "text_delta", text: "hi" }] },
		]);
		const events = await collect(
			client.stream(request, new AbortController().signal),
		);
		expect(events).toEqual([
			{ type: "text_delta", text: "hi" },
			{ type: "done" },
		]);
	});

	test("an existing done event is not duplicated", async () => {
		const done: LlmEvent = {
			type: "done",
			usage: { input_tokens: 1, output_tokens: 2 },
		};
		const client = new ScriptedLlmClient([{ events: [done] }]);
		expect(
			await collect(client.stream(request, new AbortController().signal)),
		).toEqual([done]);
	});

	test("say() chunks text by word and the chunks rejoin to the original", async () => {
		const events = say("Your visit is booked for Tuesday.");
		const deltas = events.filter((e) => e.type === "text_delta");
		expect(deltas.length).toBeGreaterThan(3);
		expect(
			deltas.map((e) => (e.type === "text_delta" ? e.text : "")).join(""),
		).toBe("Your visit is booked for Tuesday.");
		expect(events.at(-1)).toEqual({ type: "done" });
	});

	test("error step rejects with the given kind", async () => {
		const client = new ScriptedLlmClient([{ error: "rate_limit" }]);
		const error = await collect(
			client.stream(request, new AbortController().signal),
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(LlmError);
		expect((error as LlmError).kind).toBe("rate_limit");
	});

	test("respond step sees the request", async () => {
		const client = new ScriptedLlmClient([
			{
				respond: (req) => [
					{ type: "text_delta", text: `saw ${req.messages.length} message(s)` },
				],
			},
		]);
		const events = await collect(
			client.stream(request, new AbortController().signal),
		);
		expect(events[0]).toEqual({ type: "text_delta", text: "saw 1 message(s)" });
	});

	test("delay step waits, then runs the inner step", async () => {
		vi.useFakeTimers();
		const client = new ScriptedLlmClient([
			{
				delay_ms: 20,
				// biome-ignore lint/suspicious/noThenProperty: the step shape is fixed by the spec
				then: { events: [{ type: "text_delta", text: "late" }] },
			},
		]);
		let events: LlmEvent[] | undefined;
		const done = collect(
			client.stream(request, new AbortController().signal),
		).then((out) => {
			events = out;
		});
		await vi.advanceTimersByTimeAsync(19);
		expect(events).toBeUndefined(); // not a millisecond early
		await vi.advanceTimersByTimeAsync(1);
		await done;
		expect(events?.[0]).toEqual({ type: "text_delta", text: "late" });
	});

	test("delay step honours abort with kind aborted", async () => {
		vi.useFakeTimers();
		const client = new ScriptedLlmClient([
			// biome-ignore lint/suspicious/noThenProperty: the step shape is fixed by the spec
			{ delay_ms: 10_000, then: { events: [] } },
		]);
		const controller = new AbortController();
		let error: unknown;
		const pending = collect(client.stream(request, controller.signal)).catch(
			(e: unknown) => {
				error = e;
			},
		);
		await vi.advanceTimersByTimeAsync(10);
		expect(error).toBeUndefined();
		controller.abort();
		await pending;
		// Ended by the abort alone, long before the 10 s delay, with its timer cleared.
		expect(error).toBeInstanceOf(LlmError);
		expect((error as LlmError).kind).toBe("aborted");
		expect(vi.getTimerCount()).toBe(0);
	});

	test("an already aborted signal rejects immediately", async () => {
		const client = new ScriptedLlmClient([
			{ events: [{ type: "text_delta", text: "x" }] },
		]);
		const controller = new AbortController();
		controller.abort();
		const error = await collect(
			client.stream(request, controller.signal),
		).catch((e: unknown) => e);
		expect((error as LlmError).kind).toBe("aborted");
	});

	test("records every request, as copies", async () => {
		const client = new ScriptedLlmClient([{ events: [] }, { events: [] }]);
		const mutable: LlmRequest = {
			...request,
			messages: [{ role: "user", text: "a" }],
		};
		await collect(client.stream(mutable, new AbortController().signal));
		mutable.messages.push({ role: "user", text: "b" });
		await collect(client.stream(mutable, new AbortController().signal));
		expect(client.requests).toHaveLength(2);
		expect(client.requests[0]?.messages).toHaveLength(1);
		expect(client.requests[1]?.messages).toHaveLength(2);
	});

	test("an exhausted script fails clearly, naming the call count", () => {
		const client = new ScriptedLlmClient([{ events: [] }]);
		void collect(client.stream(request, new AbortController().signal));
		expect(() => client.stream(request, new AbortController().signal)).toThrow(
			/script exhausted.*2 time/,
		);
	});
});
