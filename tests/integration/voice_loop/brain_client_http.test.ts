// The transport client against a REAL brain app (buildBrainApp, scripted model, embedded
// database) over a loopback socket: every route, every documented refusal, the /spoken
// contract, a resumed call and input after the end (202, then 410).
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { BrainRefusedError } from "../../../src/voice_loop/errors.js";
import { refusalKind } from "../../../src/voice_loop/wire.js";
import {
	gate,
	HELD_MODEL_TIMEOUT_MS,
	slowModel,
} from "../http/brain_spoken_support.js";
import {
	BRAIN_TOKEN,
	type BrainFixture,
	createBrainFixture,
} from "../http/brain_support.js";
import { createTestDeps } from "../services/support.js";
import {
	CA,
	clientAt,
	drain,
	listenOn,
	rejection,
	toolCall,
	turnOf,
} from "./support.js";

let fx: BrainFixture | undefined;
afterEach(async () => {
	await fx?.close();
	fx = undefined;
});

const DECKS = "We do decks and fences. We also do roofing.";
const scripted = (...says: string[]) =>
	new ScriptedLlmClient(says.map((text) => ({ events: say(text) })));
const START = { provider: "robot", provider_call_id: "c-1" };

async function open(options: Parameters<typeof createBrainFixture>[0] = {}) {
	fx = await createBrainFixture(options);
	const base = await listenOn(fx.app);
	return { fx, base, client: clientAt(base) };
}

/** A call whose greeting was read and reported as spoken in full. */
async function greeted(client: ReturnType<typeof clientAt>, start = START) {
	const started = await client.startCall(start);
	const greeting = turnOf(await drain(started.events));
	await client.spoken(started.call_id, {
		turn_id: greeting.id,
		text: greeting.text,
		was_interrupted: false,
	});
	return { id: started.call_id, greeting };
}

const refused = async (promise: Promise<unknown>) => {
	const error = await rejection(promise);
	expect(error).toBeInstanceOf(BrainRefusedError);
	const { kind, status, code } = error as BrainRefusedError;
	return { kind, status, code };
};

describe("health", () => {
	test("healthz needs no token; readyz says ready", async () => {
		const { base, client } = await open();
		await clientAt(base, { token: "a-wrong-token-0123456789" }).healthz();
		expect(await client.readyz()).toEqual({
			status: "ready",
			database: "ok",
			llm_configured: true,
		});
	});

	test("a brain with no model: readyz is a 503 answer, not an error, and a call is refused not_ready", async () => {
		fx = await createBrainFixture();
		const app = fx.build({ llm: undefined });
		const client = clientAt(await listenOn(app));
		expect(await client.readyz()).toEqual({
			status: "unavailable",
			database: "ok",
			llm_configured: false,
		});
		expect(await refused(client.startCall(START))).toEqual({
			kind: "not_ready",
			status: 503,
			code: "llm_not_configured",
		});
	});
});

describe("POST /v1/calls", () => {
	test("a call line, then the greeting: the AI disclosure first, one turn_end with the brain's metrics", async () => {
		const { client } = await open();
		const started = await client.startCall({
			...START,
			from_e164: "+14165550123",
			to_e164: "anonymous",
		});
		expect(started.resumed).toBe(false);
		expect(started.call_id).toMatch(/^[0-9a-f-]{36}$/);
		const events = await drain(started.events);
		expect(events.map((e) => e.type)).toEqual([
			"say",
			"say",
			"say",
			"turn_end",
		]);
		expect(events[0]).toMatchObject({
			text: expect.stringMatching(/automated AI assistant/),
		});
		const end = events.at(-1);
		expect(end).toMatchObject({
			type: "turn_end",
			turn_id: "turn-1",
			metrics: { llm_calls: 0, llm_ttft_ms: null },
		});
	});

	test("starting the same provider call again resumes it: the same id, resumed, no greeting", async () => {
		const { client } = await open();
		const first = await client.startCall(START);
		await drain(first.events);
		const again = await client.startCall(START);
		expect(again).toMatchObject({ call_id: first.call_id, resumed: true });
		expect(await drain(again.events)).toEqual([]);
		// The resumed call is the live one: it still takes input.
		const events = await drain(
			await client.input(first.call_id, { kind: "silence" }),
		);
		expect(events.at(-1)?.type).toBe("turn_end");
	});

	test("more calls than the brain allows is too_many_calls (429)", async () => {
		const { client } = await open({ limits: { max_active_calls: 1 } });
		await drain((await client.startCall(START)).events);
		expect(
			await refused(client.startCall({ ...START, provider_call_id: "c-2" })),
		).toEqual({
			kind: "too_many_calls",
			status: 429,
			code: "too_many_calls",
		});
	});

	test("a failure before the first line is server_error (500)", async () => {
		const { client } = await open({
			llm: () => {
				throw new Error("the model source broke");
			},
		});
		expect(await refused(client.startCall(START))).toEqual({
			kind: "server_error",
			status: 500,
			code: "internal_error",
		});
	});
});

describe("POST /v1/calls/:id/input", () => {
	test("speech, keypad and silence each stream say lines and one turn_end", async () => {
		const { client } = await open({ llm: scripted(DECKS, "Noted.") });
		const { id } = await greeted(client);
		const speech = await drain(
			await client.input(id, {
				kind: "speech",
				text: "What do you do?",
				confidence: 0.93,
			}),
		);
		expect(speech.map((e) => e.type)).toEqual(["say", "say", "turn_end"]);
		expect(turnOf(speech)).toEqual({ id: "turn-2", text: DECKS });
		const keys = await drain(
			await client.input(id, { kind: "dtmf", digits: "2" }),
		);
		expect(keys.at(-1)).toMatchObject({ type: "turn_end", turn_id: "turn-3" });
		const silence = await drain(await client.input(id, { kind: "silence" }));
		expect(silence.at(-1)).toMatchObject({
			type: "turn_end",
			metrics: { llm_calls: 0 },
		});
	});

	test("lines arrive as they are produced: the first sentence is read while the model is still held", async () => {
		const held = gate();
		const { client } = await open({
			llm: slowModel(held.wait),
			llm_timeout_ms: HELD_MODEL_TIMEOUT_MS,
		});
		try {
			const { id } = await greeted(client);
			const events = await client.input(id, {
				kind: "speech",
				text: "I need a quote",
			});
			expect((await events.next()).value).toEqual({
				type: "say",
				turn_id: "turn-2",
				text: "Sure thing.",
			});
			held.open();
			expect((await drain(events)).map((e) => e.type)).toEqual([
				"say",
				"turn_end",
			]);
		} finally {
			held.open();
		}
	});

	test("a second input while a turn is streaming is turn_in_progress (409)", async () => {
		const held = gate();
		const { client } = await open({
			llm: slowModel(held.wait),
			llm_timeout_ms: HELD_MODEL_TIMEOUT_MS,
		});
		try {
			const { id } = await greeted(client);
			const first = await client.input(id, {
				kind: "speech",
				text: "I need a quote",
			});
			await first.next();
			expect(await refused(client.input(id, { kind: "silence" }))).toEqual({
				kind: "turn_in_progress",
				status: 409,
				code: "turn_in_progress",
			});
			held.open();
			await drain(first);
		} finally {
			held.open();
		}
	});

	test("an unknown call, and a malformed id, are call_not_found (404)", async () => {
		const { client } = await open();
		for (const id of ["00000000-0000-4000-8000-00000000ffff", "not-a-uuid"])
			expect(await refused(client.input(id, { kind: "silence" }))).toEqual({
				kind: "call_not_found",
				status: 404,
				code: "call_not_found",
			});
	});

	test("a path the brain has no route for is 404 not_found, which the client's table names route_not_found (VLR-18)", async () => {
		const { base } = await open();
		for (const [method, path] of [
			["GET", "/v1/nope"],
			["POST", "/v1/calls/00000000-0000-4000-8000-00000000ffff/nope"],
		] as const) {
			const answer = await fetch(`${base}${path}`, {
				method,
				headers: { authorization: `Bearer ${BRAIN_TOKEN}` },
			});
			const body = (await answer.json()) as { code: string };
			expect([answer.status, body]).toEqual([404, { code: "not_found" }]);
			expect(refusalKind(answer.status, body.code)).toBe("route_not_found");
		}
	});

	test("a body the brain's schema refuses is invalid_request (400)", async () => {
		const { client } = await open();
		const { id } = await greeted(client);
		expect(
			await refused(client.input(id, { kind: "dtmf", digits: "abc" })),
		).toEqual({
			kind: "invalid_request",
			status: 400,
			code: "invalid_request",
		});
	});

	test("a hang-up mid-turn: the stream is given up after its first line and /end still answers", async () => {
		const held = gate();
		const { client } = await open({
			llm: slowModel(held.wait),
			llm_timeout_ms: HELD_MODEL_TIMEOUT_MS,
		});
		try {
			const { id } = await greeted(client);
			const events = await client.input(id, {
				kind: "speech",
				text: "I need a quote",
			});
			await events.next();
			await events.return?.();
			const summary = await client.end(id, "caller_hangup");
			expect(summary).toMatchObject({
				call_id: id,
				end_reason: "caller_hangup",
			});
		} finally {
			held.open();
		}
	});
});

describe("POST /v1/calls/:id/spoken", () => {
	async function oneTurn() {
		const { client, fx } = await open({ llm: scripted(DECKS, "Okay.") });
		const { id } = await greeted(client);
		const turn = turnOf(
			await drain(
				await client.input(id, { kind: "speech", text: "What do you do?" }),
			),
		);
		return { client, fx, id, turn };
	}
	const report = (turn_id: string, text: string, was_interrupted = false) => ({
		turn_id,
		text,
		was_interrupted,
	});

	test("the whole turn is accepted (204)", async () => {
		const { client, id, turn } = await oneTurn();
		await expect(
			client.spoken(id, report(turn.id, turn.text)),
		).resolves.toBeUndefined();
	});

	test("a word-prefix with was_interrupted is accepted; the same again is a no-op; a longer one after it is spoken_not_shorter (422)", async () => {
		const { client, id, turn } = await oneTurn();
		await client.spoken(id, report(turn.id, "We do decks", true));
		await client.spoken(id, report(turn.id, "we do DECKS!", true));
		expect(
			await refused(
				client.spoken(id, report(turn.id, "We do decks and fences", true)),
			),
		).toEqual({
			kind: "spoken_not_shorter",
			status: 422,
			code: "spoken_not_shorter",
		});
	});

	test("text that is not a prefix of the turn is spoken_not_a_prefix (422)", async () => {
		const { client, id, turn } = await oneTurn();
		for (const text of ["We do patios", `${turn.text} Today.`, "do decks"])
			expect(
				await refused(client.spoken(id, report(turn.id, text, true))),
			).toEqual({
				kind: "spoken_not_a_prefix",
				status: 422,
				code: "spoken_not_a_prefix",
			});
	});

	test("an unknown turn is turn_not_found (404); an unknown call is call_not_found (404)", async () => {
		const { client, id, turn } = await oneTurn();
		expect(
			await refused(client.spoken(id, report("turn-99", "We do decks"))),
		).toEqual({
			kind: "turn_not_found",
			status: 404,
			code: "turn_not_found",
		});
		expect(
			await refused(
				client.spoken(
					"00000000-0000-4000-8000-00000000ffff",
					report(turn.id, turn.text),
				),
			),
		).toMatchObject({ kind: "call_not_found" });
	});

	test("a report carried inside the next input is applied without a line; a refused one comes back as the stream's first line and the input still runs", async () => {
		const { client, id, turn } = await oneTurn();
		const accepted = await drain(
			await client.input(
				id,
				{ kind: "speech", text: "And fences?" },
				{ spoken: report(turn.id, "We do decks", true) },
			),
		);
		expect(accepted.map((e) => e.type)).toEqual(["say", "turn_end"]);
		const dropped = await drain(
			await client.input(
				id,
				{ kind: "silence" },
				{ spoken: report(turnOf(accepted).id, "Nothing like it", true) },
			),
		);
		expect(dropped[0]).toEqual({
			type: "spoken_report_refused",
			code: "not_a_prefix",
		});
		expect(dropped.at(-1)?.type).toBe("turn_end");
	});
});

describe("authorization", () => {
	test("a wrong token is unauthorized (401); after ten, the address is rate_limited (429) even with the right one", async () => {
		const { base, client } = await open();
		const wrong = clientAt(base, { token: "a-wrong-token-0123456789" });
		for (let i = 0; i < 10; i++)
			expect(await refused(wrong.readyz())).toEqual({
				kind: "unauthorized",
				status: 401,
				code: "unauthorized",
			});
		const error = await rejection(client.readyz());
		expect(error).toMatchObject({
			kind: "rate_limited",
			status: 429,
			code: "rate_limited",
			retry_after_s: 300,
		});
		expect(String(error)).not.toContain("a-wrong-token");
	});
});

describe("POST /v1/calls/:id/transfer-result", () => {
	const HANDOFF = { ...CA, handoff: { transfer_target_e164: "+12025550123" } };

	test("a transfer action names the configured target; a failed transfer streams the fallback turn", async () => {
		const llm = new ScriptedLlmClient([
			toolCall("transfer_to_human", { reason: "caller_request" }),
			toolCall("request_callback", {
				reason: "Transfer failed; caller wants a person",
			}),
			{ events: say("") },
		]);
		const { client } = await open({
			llm,
			services: await createTestDeps(HANDOFF),
		});
		const { id } = await greeted(client);
		const asked = await drain(
			await client.input(id, {
				kind: "speech",
				text: "I want to speak to a person.",
			}),
		);
		expect(asked).toContainEqual({
			type: "action",
			action: { kind: "transfer", target_e164: "+12025550123" },
		});
		const turn = turnOf(asked);
		await client.spoken(id, {
			turn_id: turn.id,
			text: turn.text,
			was_interrupted: false,
		});
		const fallback = await drain(await client.transferResult(id, "failed"));
		expect(turnOf(fallback).text).toMatch(/couldn't reach anyone/);
		expect(fallback.at(-1)?.type).toBe("turn_end");
		expect(
			await refused(
				client.transferResult("00000000-0000-4000-8000-00000000ffff", "failed"),
			),
		).toMatchObject({ kind: "call_not_found", status: 404 });
	});
});

describe("POST /v1/calls/:id/end, and input after it", () => {
	test("the summary; ending again gives the same summary; a call nobody knows is call_not_found", async () => {
		const { client } = await open({ llm: scripted(DECKS) });
		const { id } = await greeted(client);
		await drain(
			await client.input(id, { kind: "speech", text: "What do you do?" }),
		);
		const summary = await client.end(id, "caller_hangup");
		expect(summary).toMatchObject({
			call_id: id,
			end_reason: "caller_hangup",
			is_urgent: false,
		});
		expect(summary.metrics).toHaveLength(2);
		expect(await client.end(id, "provider_failure")).toEqual(summary);
		expect(
			await refused(
				client.end("00000000-0000-4000-8000-00000000ffff", "caller_hangup"),
			),
		).toMatchObject({ kind: "call_not_found", status: 404 });
	});

	test("input after the end is kept (202 late_input_kept) within the grace, then refused (410 call_ended); a report is call_not_found", async () => {
		const { client, fx } = await open({ llm: scripted(DECKS) });
		const { id, greeting } = await greeted(client);
		await client.end(id, "caller_hangup");
		expect(
			await refused(client.input(id, { kind: "speech", text: "Hello?" })),
		).toEqual({
			kind: "late_input_kept",
			status: 202,
			code: "call_ended",
		});
		expect(
			await refused(
				client.spoken(id, {
					turn_id: greeting.id,
					text: "",
					was_interrupted: true,
				}),
			),
		).toMatchObject({ kind: "call_not_found", status: 404 });
		expect(await refused(client.transferResult(id, "failed"))).toMatchObject({
			kind: "call_not_found",
			status: 404,
		});
		fx.deps.clock.advance(60_001); // the brain's own clock, injected: no waiting
		expect(
			await refused(client.input(id, { kind: "speech", text: "Hello?" })),
		).toEqual({
			kind: "call_ended",
			status: 410,
			code: "call_ended",
		});
	});

	test("starting an ended call again answers resumed with the ended call's id (it takes no input)", async () => {
		const { client } = await open();
		const { id } = await greeted(client);
		await client.end(id, "caller_hangup");
		const again = await client.startCall(START);
		expect(again).toMatchObject({ call_id: id, resumed: true });
		expect(await drain(again.events)).toEqual([]);
		expect(await refused(client.input(id, { kind: "silence" }))).toMatchObject({
			kind: "late_input_kept",
		});
	});
});
