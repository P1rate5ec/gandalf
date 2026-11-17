// Wave 2 task 8, fix round 1 (ruling M): /end and the idle sweep against the call lock.
// - /end does not take the lock. A report still WAITING for the lock when /end arrives answers
//   404 call_not_found once it gets the lock, writes nothing, and nothing hangs. A turn waiting
//   there is input after the end (D-024, D-027 EC-8): 202 call_ended, screened and kept as the
//   caller's words, never spoken, no model call, no tool.
// - sweepIdle skips a call whose lock is busy and sweeps it once the lock is free.
//
// Holding the lock with a report: `src/services/calls.js` is mocked as a pass-through whose
// `markTurnSpoken` can be held at a gate, so a /spoken report sits inside the lock.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { calls as callsTable } from "../../../src/db/schema.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { until } from "../../support/until.js";
import {
	gate,
	gatedTurn,
	SpokenCalls,
	tracked,
	trackedResult,
	turnOf,
	watchLocks,
} from "./brain_spoken_support.js";
import { startCall } from "./brain_support.js";

const hold = vi.hoisted(() => ({
	armed: false,
	entered: false,
	release: Promise.resolve(),
}));
vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return {
		...actual,
		markTurnSpoken: async (
			...args: Parameters<typeof actual.markTurnSpoken>
		) => {
			if (hold.armed) {
				hold.armed = false;
				hold.entered = true;
				await hold.release;
			}
			return actual.markTurnSpoken(...args);
		},
	};
});

const calls = new SpokenCalls();
let openHold: () => void = () => {};
let locks: ReturnType<typeof watchLocks>;
beforeEach(() => {
	locks = watchLocks();
});
afterEach(async () => {
	locks.restore();
	openHold();
	hold.armed = false;
	hold.entered = false;
	await calls.close();
});

/** The next report's first write stops at a gate until `openHold()`. */
function armHold(): void {
	const g = gate();
	hold.release = g.wait;
	openHold = g.open;
	hold.armed = true;
}

const speech = (text: string) => ({ kind: "speech", text });

describe("/end while something waits for the lock", () => {
	test("a report waiting behind a turn answers 404 call_not_found after /end and writes nothing", async () => {
		const turn = await gatedTurn(calls);
		let pendingWhileHeld = false;
		let ended: Response | undefined;
		let report: ReturnType<typeof tracked> | undefined;
		try {
			report = tracked(
				turn.post(`/v1/calls/${turn.callId}/spoken`, {
					turn_id: turn.turnId,
					text: "Sure thing.",
					was_interrupted: true,
				}),
			);
			// The server took the report and its lock queued it behind the held turn.
			pendingWhileHeld =
				!(await locks.claimed("report")).settled && !report.done;
			ended = await turn.post(`/v1/calls/${turn.callId}/end`, {
				reason: "caller_hangup",
			});
		} finally {
			turn.open();
		}
		expect(pendingWhileHeld).toBe(true);
		expect(ended?.status).toBe(200);
		await turn.reading;
		const answered = await report.response;
		expect(answered.status).toBe(404);
		expect(await answered.json()).toEqual({ code: "call_not_found" });
		// Nothing the report carried was written.
		const rows = await calls.assistantRows(turn.callId);
		expect(rows.filter((r) => r.wasInterrupted)).toHaveLength(0);
		expect(rows.map((r) => r.text)).not.toContain("Sure thing.");
		expect(await calls.actions(turn.callId)).not.toContain("read_back_spoken");
		// D-027 EC-8: a later input inside the grace is taken (202 call_ended), not a hang, and
		// kept as the caller's words; nothing is said.
		const later = await turn.post(
			`/v1/calls/${turn.callId}/input`,
			speech("Hello?"),
		);
		expect(later.status).toBe(202);
		expect(await later.json()).toEqual({ code: "call_ended" });
		expect((await calls.callerRows(turn.callId)).map((r) => r.text)).toContain(
			"Hello?",
		);
	});

	test("a turn waiting behind a report when /end arrives is screened and kept (202 call_ended): never spoken, no model call, no tool", async () => {
		const llm = new ScriptedLlmClient([
			{ events: say("Sure thing.") },
			{ events: say("Okay.") },
		]);
		const { callId, t1 } = await calls.oneTurn(llm);
		// Task 9 (ruling G): the held write sits inside the report's transaction, which on the
		// single-connection test database blocks every other query until it ends. So the
		// database is read before the hold, and /end is started (it marks the call ending at
		// once, before any write) but finishes only after the gate opens.
		const callerBefore = (await calls.callerRows(callId)).length;
		const assistantBefore = (await calls.assistantRows(callId)).length;
		armHold();
		const report = trackedResult(calls.spoken(callId, t1.id, "Sure thing."));
		await until(() => hold.entered);
		const turnsBefore = locks.claims.filter((c) => c.kind === "turn").length;
		const waiting = trackedResult(
			calls.post(`/v1/calls/${callId}/input`, speech("Hello?")),
		);
		// The input reached the call's lock and waits behind the report (a refusal settles at once).
		const turnWaited =
			!(await locks.claimed("turn", turnsBefore + 1)).settled && !waiting.done;
		const ending = calls.post(`/v1/calls/${callId}/end`, {
			reason: "caller_hangup",
		});
		// The server has taken /end (the call is marked ending) before the report goes on.
		await locks.ended();
		openHold();
		const ended = await ending;
		expect(ended.statusCode).toBe(200);
		await report.response;
		const answered = await waiting.response;
		expect(turnWaited).toBe(true);
		expect(answered.statusCode).toBe(202);
		expect(answered.json()).toEqual({ code: "call_ended" });
		// D-027 EC-8: the waiting input is kept as the caller's words (once) and runs nothing:
		// no model request (so no tool), nothing new said.
		const callerAfter = await calls.callerRows(callId);
		expect(callerAfter.length).toBe(callerBefore + 1);
		expect(callerAfter.map((r) => r.text)).toContain("Hello?");
		expect((await calls.assistantRows(callId)).length).toBe(assistantBefore);
		expect(llm.requests).toHaveLength(1);
	});
});

describe("the idle sweep and the call lock", () => {
	test("sweepIdle skips a call whose lock is busy and sweeps it once the lock is free", async () => {
		const fx = await calls.open({
			llm: new ScriptedLlmClient([{ events: say("Sure thing.") }]),
			limits: { max_active_calls: 1, idle_session_ms: 15 * 60_000 },
		});
		const { callId } = await startCall(fx.app, "sweep-1");
		const first = await calls.input(callId, speech("What do you do?"));
		const t1 = turnOf(first.lines);
		const endReason = async () =>
			(await fx.deps.db.select().from(callsTable)).find((c) => c.id === callId)
				?.endReason ?? null;
		armHold();
		const report = trackedResult(calls.spoken(callId, t1.id, "Sure thing."));
		await until(() => hold.entered);
		fx.deps.clock.advance(16 * 60_000);
		// The sweep's busy check is synchronous; a sweep that finalized the busy call would
		// wait on the report's open transaction (Task 9, ruling G), which ends only once the
		// hold opens below: this tick would never settle and the test would time out.
		await fx.scheduler.tick();
		openHold();
		expect((await report.response).statusCode).toBe(204);
		// Read once the report's transaction has ended.
		expect(await endReason()).toBeNull(); // busy: skipped although idle long enough
		fx.deps.clock.advance(16 * 60_000);
		await fx.scheduler.tick();
		expect(await endReason()).toBe("provider_failure");
		const after = await calls.input(callId, speech("Hello?"));
		expect(after.res.statusCode).toBe(404);
	});
});
