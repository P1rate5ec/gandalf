import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
} from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { calls } from "../../../src/db/schema.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";
import { createTestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	countRows,
	createBrainFixture,
	parseNdjson,
	startCall,
} from "./brain_support.js";

let fx: BrainFixture;
afterEach(async () => {
	await fx?.close();
});

const post = (url: string, payload: object) =>
	fx.app.inject({ method: "POST", url, headers: AUTH, payload });

describe("a full call over HTTP", () => {
	beforeEach(async () => {
		fx = await createBrainFixture({
			llm: new ScriptedLlmClient([
				{ events: say("Happy to help with that. Which city is the job in?") },
			]),
		});
	});

	test("start, greet, speak, report spoken, end, then the database holds it all", async () => {
		const started = await startCall(fx.app);
		expect(started.res.statusCode).toBe(200);
		expect(started.res.headers["content-type"]).toContain(
			"application/x-ndjson",
		);
		expect(started.lines[0]).toMatchObject({ type: "call" });
		expect(started.lines[0]?.resumed).toBeUndefined();
		const greeting = started.lines.filter((l) => l.type === "say");
		expect(greeting.length).toBeGreaterThanOrEqual(2);
		expect(started.lines.at(-1)?.type).toBe("turn_end");
		const callId = started.callId;

		const turn = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "Hi, I need a deck built at my house.",
			confidence: 0.93,
		});
		expect(turn.statusCode).toBe(200);
		expect(turn.headers["content-type"]).toContain("application/x-ndjson");
		const lines = parseNdjson(turn.body);
		const says = lines.filter((l) => l.type === "say");
		expect(says.map((l) => l.text)).toEqual([
			"Happy to help with that.",
			"Which city is the job in?",
		]);
		expect(lines.at(-1)?.type).toBe("turn_end");
		const turnId = String(says[0]?.turn_id);

		const spoken = await post(`/v1/calls/${callId}/spoken`, {
			turn_id: turnId,
			text: says.map((l) => l.text).join(" "),
			was_interrupted: false,
		});
		expect(spoken.statusCode).toBe(204);
		expect(spoken.body).toBe("");

		const ended = await post(`/v1/calls/${callId}/end`, {
			reason: "caller_hangup",
		});
		expect(ended.statusCode).toBe(200);
		const summary = ended.json();
		expect(summary).toMatchObject({
			call_id: callId,
			end_reason: "caller_hangup",
		});
		expect(summary.turn_count).toBeGreaterThanOrEqual(2);

		const [row] = await fx.deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, callId));
		expect(row?.endReason).toBe("caller_hangup");
		expect(row?.providerCallId).toBe("pc-1");
		expect(await countRows(fx.deps, "calls")).toBe(1);
		expect(await countRows(fx.deps, "call_turns")).toBeGreaterThanOrEqual(3);
		expect(await countRows(fx.deps, "audit_events")).toBeGreaterThan(0);
	});

	test("end is idempotent and a finished call runs no more turns", async () => {
		const { callId } = await startCall(fx.app);
		const first = await post(`/v1/calls/${callId}/end`, {
			reason: "caller_hangup",
		});
		const second = await post(`/v1/calls/${callId}/end`, {
			reason: "provider_failure",
		});
		expect(second.statusCode).toBe(200);
		expect(second.json().end_reason).toBe(first.json().end_reason);
		const turnsBefore = await countRows(fx.deps, "call_turns");
		const input = await post(`/v1/calls/${callId}/input`, {
			kind: "silence",
		});
		// D-024, D-027 EC-8: input after /end inside the grace is taken (202 call_ended) and
		// screened; silence carries no words, so nothing is kept and no turn runs.
		expect(input.statusCode).toBe(202);
		expect(input.json()).toEqual({ code: "call_ended" });
		expect(await countRows(fx.deps, "call_turns")).toBe(turnsBefore);
	});

	test("DTMF and silence inputs are accepted", async () => {
		const { callId } = await startCall(fx.app);
		// The scripted model has one step; a keypad digit with nothing pending is handled without it or fails closed, never a 5xx from validation.
		const dtmf = await post(`/v1/calls/${callId}/input`, {
			kind: "dtmf",
			digits: "1#",
		});
		expect(dtmf.statusCode).toBe(200);
	});

	test("a repeated start for a live call does not greet twice", async () => {
		const first = await startCall(fx.app, "dup-1");
		const turnsBefore = await countRows(fx.deps, "call_turns");
		const again = await startCall(fx.app, "dup-1");
		expect(again.lines).toEqual([
			{ type: "call", call_id: first.callId, resumed: true },
		]);
		expect(await countRows(fx.deps, "call_turns")).toBe(turnsBefore);
		expect(await countRows(fx.deps, "calls")).toBe(1);
	});
});

describe("one input at a time per call", () => {
	test("a second concurrent input gets 409 turn_in_progress", async () => {
		let release: () => void = () => {};
		let reached: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const atModel = new Promise<void>((r) => {
			reached = r;
		});
		const slow: LlmClient = {
			async *stream(): AsyncGenerator<LlmEvent> {
				reached();
				await gate;
				for (const e of say("Okay.")) yield e;
			},
		};
		fx = await createBrainFixture({ llm: slow });
		const { callId } = await startCall(fx.app);
		const first = post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "hello there",
		});
		await atModel;
		const second = await post(`/v1/calls/${callId}/input`, { kind: "silence" });
		expect(second.statusCode).toBe(409);
		expect(second.json()).toEqual({ code: "turn_in_progress" });
		release();
		expect((await first).statusCode).toBe(200);
		const third = await post(`/v1/calls/${callId}/input`, { kind: "silence" });
		expect(third.statusCode).toBe(200);
	});
});

describe("sessions that go away", () => {
	test("idle sessions are finalized with provider_failure and free their slot", async () => {
		fx = await createBrainFixture({
			limits: { max_active_calls: 1, idle_session_ms: 15 * 60_000 },
		});
		expect(fx.scheduler.isScheduled).toBe(true);
		const { callId } = await startCall(fx.app, "idle-1");
		fx.deps.clock.advance(14 * 60_000);
		await fx.scheduler.tick();
		expect(
			(await post(`/v1/calls/${callId}/input`, { kind: "silence" })).statusCode,
		).not.toBe(404);
		fx.deps.clock.advance(16 * 60_000);
		await fx.scheduler.tick();
		const [row] = await fx.deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, callId));
		expect(row?.endReason).toBe("provider_failure");
		expect(
			(await post(`/v1/calls/${callId}/input`, { kind: "silence" })).statusCode,
		).toBe(404);
		const next = await startCall(fx.app, "idle-2");
		expect(next.res.statusCode).toBe(200);
	});

	test("/end still works for a call whose session is gone (restart) and is idempotent", async () => {
		fx = await createBrainFixture();
		const { callId } = await startCall(fx.app, "restart-1");
		const restarted = fx.build();
		const ended = await restarted.inject({
			method: "POST",
			url: `/v1/calls/${callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		expect(ended.statusCode).toBe(200);
		expect(ended.json()).toMatchObject({
			call_id: callId,
			end_reason: "caller_hangup",
		});
		const [row] = await fx.deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, callId));
		expect(row?.endReason).toBe("caller_hangup");
		const again = await restarted.inject({
			method: "POST",
			url: `/v1/calls/${callId}/end`,
			headers: AUTH,
			payload: { reason: "provider_failure" },
		});
		expect(again.statusCode).toBe(200);
		expect(again.json().end_reason).toBe("caller_hangup");
		// Input for a session that is gone is a 404, not a resurrection.
		const input = await restarted.inject({
			method: "POST",
			url: `/v1/calls/${callId}/input`,
			headers: AUTH,
			payload: { kind: "silence" },
		});
		expect(input.statusCode).toBe(404);
	});

	test("/end for a gone session with the database down is a 503 with no internals", async () => {
		const failing = await createFailingTestDatabase();
		const base = await createTestDeps();
		const services = { ...base, db: failing.db };
		fx = await createBrainFixture({ services });
		const { callId } = await startCall(fx.app, "down-1");
		const restarted = fx.build();
		failing.goDown();
		const res = await restarted.inject({
			method: "POST",
			url: `/v1/calls/${callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		expect(res.statusCode).toBe(503);
		expect(res.json()).toEqual({ code: "database_unavailable" });
		failing.goUp();
		await fx.close();
		await base.close();
		await failing.close();
		fx = undefined as never;
	});

	test("a start while the database is down still answers, with a handle and a spooled lead", async () => {
		const failing = await createFailingTestDatabase();
		const base = await createTestDeps();
		const services = { ...base, db: failing.db };
		fx = await createBrainFixture({ services });
		failing.goDown();
		const started = await startCall(fx.app, "spool-1");
		expect(started.res.statusCode).toBe(200);
		expect(started.callId).toMatch(/^[0-9a-f-]{36}$/);
		expect(started.lines.some((l) => l.type === "say")).toBe(true);
		const ended = await post(`/v1/calls/${started.callId}/end`, {
			reason: "caller_hangup",
		});
		expect(ended.statusCode).toBe(200);
		failing.goUp();
		await fx.close();
		await base.close();
		await failing.close();
		fx = undefined as never;
	});

	test("a model that fails mid-call degrades inside the session, not as a 5xx", async () => {
		const broken: LlmClient = {
			stream(): AsyncIterable<LlmEvent> {
				throw new LlmError("unavailable", "boom");
			},
		};
		fx = await createBrainFixture({ llm: broken });
		const { callId } = await startCall(fx.app);
		const res = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "I need a quote",
		});
		expect(res.statusCode).toBe(200);
		expect(parseNdjson(res.body).some((l) => l.type === "say")).toBe(true);
	});
});
