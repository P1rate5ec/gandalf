// BR-1 (voice-loop review, High for a live call): a turn the transport walks away from releases its
// lock at once, the model request is aborted, and the words already sent stay on the record so the
// heard prefix can be reported. Real sockets, a model held by a gate that is NEVER opened before the
// assertions: only the abort can end the turn.
import { afterEach, describe, expect, test } from "vitest";
import type { LlmClient, LlmEvent } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { until } from "../../support/until.js";
import {
	assistantTexts,
	gate,
	HELD_MODEL_TIMEOUT_MS,
	listen,
	readLines,
	SpokenCalls,
} from "./brain_spoken_support.js";
import type { Line } from "./brain_support.js";

const calls = new SpokenCalls();
const held = { open: () => {} };
afterEach(async () => {
	held.open();
	await calls.close();
});

const speech = (text: string) => ({ kind: "speech", text });

interface Model extends LlmClient {
	requests: Parameters<LlmClient["stream"]>[0][];
	signals: AbortSignal[];
}

/** The first request says `first`, then is held until the gate opens; later ones say `later`. */
function heldModel(first: string, later = "Okay then."): Model {
	const g = gate();
	held.open = g.open;
	const model: Model = {
		requests: [],
		signals: [],
		async *stream(request, signal): AsyncGenerator<LlmEvent> {
			model.requests.push(request);
			model.signals.push(signal);
			if (model.requests.length > 1) {
				yield* say(later);
				return;
			}
			for (const e of say(first).slice(0, -1)) yield e;
			await g.wait; // ignores the signal, as a client that never noticed it would
			yield* say("never heard.");
		},
	};
	return model;
}

async function open(model: Model) {
	const fx = await calls.open({
		llm: model,
		llm_timeout_ms: HELD_MODEL_TIMEOUT_MS,
	});
	return listen(fx);
}

/** Posts an input and reads its lines as they arrive. */
async function stream(
	call: Awaited<ReturnType<typeof open>>,
	body: object,
	signal?: AbortSignal,
) {
	const res = await call.post(`/v1/calls/${call.callId}/input`, body, signal);
	const lines: Line[] = [];
	const reading = readLines(res, (l) => lines.push(l));
	reading.catch(() => {});
	return { res, lines, reading };
}

describe("a stream the transport walks away from", () => {
	test("mid-turn: the model is aborted, the lock is free, and the heard prefix is kept", async () => {
		const model = heldModel("Sure thing. We can W");
		const call = await open(model);
		const client = new AbortController();
		const turn = await stream(call, speech("I need a quote"), client.signal);
		await until(() => turn.lines.some((l) => l.type === "say"));
		const turnId = String(turn.lines.find((l) => l.type === "say")?.turn_id);
		const closed = call.closedSockets();
		client.abort();
		await until(() => call.closedSockets() > closed);
		const next = await stream(call, {
			...speech("Actually, are you open?"),
			spoken: { turn_id: turnId, text: "Sure", was_interrupted: true },
		});
		expect(next.res.status).toBe(200);
		await next.reading;
		expect(next.lines.map((l) => l.type)).toEqual(["say", "turn_end"]);
		expect(model.signals[0]?.aborted).toBe(true);
		const rows = await calls.assistantRows(call.callId);
		expect(rows.map((r) => [r.text, r.wasInterrupted]).slice(1)).toEqual([
			["Sure", true],
			["Okay then.", false],
		]);
		expect(assistantTexts(model.requests[1])).toContain(
			"Sure [interrupted by caller]",
		);
	});

	test("before anything was said: the next words are taken at once and both are on the record", async () => {
		const model = heldModel("W");
		const call = await open(model);
		const client = new AbortController();
		const gone = call
			.post(
				`/v1/calls/${call.callId}/input`,
				speech("I need a quote"),
				client.signal,
			)
			.catch(() => undefined);
		await until(() => model.requests.length === 1);
		const closed = call.closedSockets();
		client.abort();
		await gone;
		await until(() => call.closedSockets() > closed);
		const next = await stream(call, speech("for a fence"));
		expect(next.res.status).toBe(200);
		await next.reading;
		expect((await calls.callerRows(call.callId)).map((r) => r.text)).toEqual([
			"I need a quote",
			"for a fence",
		]);
		expect(model.signals[0]?.aborted).toBe(true);
	});

	test("a hang-up mid-thought: /end files that the last words were not answered", async () => {
		const model = heldModel("W");
		const call = await open(model);
		const client = new AbortController();
		const gone = call
			.post(
				`/v1/calls/${call.callId}/input`,
				speech("please call me back about my fence"),
				client.signal,
			)
			.catch(() => undefined);
		await until(() => model.requests.length === 1);
		client.abort();
		await gone;
		const ended = await call.post(`/v1/calls/${call.callId}/end`, {
			reason: "caller_hangup",
		});
		expect(ended.status).toBe(200);
		const summary = (await ended.json()) as { task_ids: string[] };
		expect(summary.task_ids).toHaveLength(1);
	});
});

describe("words that cut in on a running turn", () => {
	test("interrupt: true stops the running turn, which still ends with turn_end, and is answered", async () => {
		const model = heldModel("Sure thing. W");
		const call = await open(model);
		const first = await stream(call, speech("I need a quote"));
		await until(() => first.lines.some((l) => l.type === "say"));
		const next = await stream(call, { ...speech("Wait"), interrupt: true });
		expect(next.res.status).toBe(200);
		await next.reading;
		await first.reading;
		expect(first.lines.map((l) => l.type)).toEqual(["say", "turn_end"]);
		expect(next.lines.map((l) => l.type)).toEqual(["say", "turn_end"]);
		expect((await calls.assistantRows(call.callId)).at(1)?.text).toBe(
			"Sure thing.",
		);
	});

	test("a report that says the running turn was interrupted cuts it as well", async () => {
		const model = heldModel("Sure thing. W");
		const call = await open(model);
		const first = await stream(call, speech("I need a quote"));
		await until(() => first.lines.some((l) => l.type === "say"));
		const turn_id = String(first.lines[0]?.turn_id);
		const next = await stream(call, {
			...speech("Wait"),
			spoken: { turn_id, text: "Sure", was_interrupted: true },
		});
		expect(next.res.status).toBe(200);
		await next.reading;
		expect(next.lines.map((l) => l.type)).toEqual(["say", "turn_end"]);
	});

	test("without either, a second input during a turn is still refused", async () => {
		const model = heldModel("Sure thing. W");
		const call = await open(model);
		const first = await stream(call, speech("I need a quote"));
		await until(() => first.lines.some((l) => l.type === "say"));
		const next = await stream(call, speech("Hello?"));
		expect(next.res.status).toBe(409);
		expect(model.signals[0]?.aborted).toBe(false);
	});
});
