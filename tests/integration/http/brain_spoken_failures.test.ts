// Wave 2 task 8, ruling G and the coordinator's lock-release cases: a report whose application
// throws, a client that goes away mid-turn and a turn that fails must never lose the input or
// leave the call's lock held (a held lock means 409 for every later input, and the idle sweep
// skips busy calls).
//
// Failure injection: `src/services/calls.js` is mocked as a pass-through. A test arms a
// one-time throw of a plain Error (not a database outage) in `markTurnSpoken`, the first write
// a report makes, or in `appendTurn` for an assistant row (persistTurn), which makes the turn
// fail after it has spoken.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { expectPresent } from "../../support/narrow.js";
import { until } from "../../support/until.js";
import {
	assistantTexts,
	CA,
	gatedTurn,
	SpokenCalls,
	saveDetails,
	tracked,
	turnOf,
	watchLocks,
} from "./brain_spoken_support.js";

const inject = vi.hoisted(() => ({ markTurnSpoken: 0, assistantAppend: 0 }));
vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return {
		...actual,
		markTurnSpoken: async (
			...args: Parameters<typeof actual.markTurnSpoken>
		) => {
			if (inject.markTurnSpoken > 0) {
				inject.markTurnSpoken -= 1;
				throw new Error("injected markTurnSpoken failure");
			}
			return actual.markTurnSpoken(...args);
		},
		appendTurn: async (...args: Parameters<typeof actual.appendTurn>) => {
			if (inject.assistantAppend > 0 && args[2].role === "assistant") {
				inject.assistantAppend -= 1;
				throw new Error("injected appendTurn failure");
			}
			return actual.appendTurn(...args);
		},
	};
});

const calls = new SpokenCalls();
let locks: ReturnType<typeof watchLocks>;
beforeEach(() => {
	locks = watchLocks();
});
afterEach(async () => {
	locks.restore();
	inject.markTurnSpoken = 0;
	inject.assistantAppend = 0;
	await calls.close();
});

const speech = (text: string) => ({ kind: "speech", text });

describe("a report that throws", () => {
	test("an embedded report whose application throws is dropped with code error; the input runs and the lock is released", async () => {
		const llm = new ScriptedLlmClient([
			{ events: [saveDetails] },
			{ events: say("I am here.") },
			{ events: say("Still here.") },
		]);
		const { callId, t1 } = await calls.oneTurn(
			llm,
			"I'm Ana Lima, 416 555 0123",
			CA,
		);
		inject.markTurnSpoken = 1;
		// The full emitted text: applied, it would mark the read-back heard.
		const { res, lines } = await calls.input(callId, {
			...speech("Hello?"),
			spoken: { turn_id: t1.id, text: t1.text, was_interrupted: false },
		});
		expect(res.statusCode).toBe(200);
		expect(inject.markTurnSpoken).toBe(0); // the injected throw fired
		expect(lines[0]).toEqual({ type: "spoken_report_refused", code: "error" });
		expect(lines.some((l) => l.type === "say")).toBe(true);
		expect((await calls.callerRows(callId)).map((r) => r.text)).toContain(
			"Hello?",
		);
		expect(await calls.auditData(callId, "spoken_report_refused")).toEqual({
			code: "error",
		});
		const [proposal] = await calls.pending(callId);
		expect(proposal?.readBackSpokenAt).toBeNull();
		expect(await calls.actions(callId)).not.toContain("read_back_spoken");
		const next = await calls.input(callId, speech("Are you there?"));
		expect(next.res.statusCode).toBe(200);
		expect(next.lines.some((l) => l.type === "say")).toBe(true);
	});

	test("a /spoken report that throws gets the route's error answer and releases the report lock", async () => {
		const llm = new ScriptedLlmClient([
			{ events: say("Sure thing.") },
			{ events: say("Okay.") },
		]);
		const { callId, t1 } = await calls.oneTurn(llm);
		inject.markTurnSpoken = 1;
		const failed = await calls.spoken(callId, t1.id, t1.text);
		expect(inject.markTurnSpoken).toBe(0);
		expect(failed.statusCode).toBe(500);
		expect(failed.json()).toEqual({ code: "internal_error" });
		const next = await calls.input(callId, speech("Hello?"));
		expect(next.res.statusCode).toBe(200);
		const t2 = turnOf(next.lines);
		const later = await calls.spoken(callId, t2.id, t2.text);
		expect(later.statusCode).toBe(204);
	});
});

describe("the lock is released when a turn ends badly", () => {
	test("a client that disconnects mid-stream releases the turn lock and a queued report resolves", async () => {
		const client = new AbortController();
		const turn = await gatedTurn(calls, client.signal);
		let pendingWhileHeld = false;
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
			const closedBefore = turn.closedSockets();
			client.abort(); // the transport goes away mid-turn
			// The server has seen the stream's socket close while the turn is still held.
			await until(() => turn.closedSockets() > closedBefore);
		} finally {
			turn.open();
		}
		const answered = await report.response;
		// The turn never finished, so it may have no stored record: either answer is clean.
		expect([204, 404]).toContain(answered.status);
		const next = await turn.post(
			`/v1/calls/${turn.callId}/input`,
			speech("Hello?"),
		);
		expect(next.status).toBe(200);
		await next.text();
		expect(pendingWhileHeld).toBe(true); // it was queued behind the turn
	});

	test("a report queued behind a turn that fails still resolves and the lock is free afterwards", async () => {
		const turn = await gatedTurn(calls);
		let pendingWhileHeld = false;
		let report: ReturnType<typeof tracked> | undefined;
		try {
			inject.assistantAppend = 1; // persistTurn will throw once the turn has spoken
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
		} finally {
			turn.open();
		}
		await turn.reading;
		expect(inject.assistantAppend).toBe(0);
		expect(turn.lines.at(-1)).toEqual({
			type: "error",
			code: "internal_error",
		});
		const answered = await report.response;
		expect([204, 404]).toContain(answered.status);
		const next = await turn.post(
			`/v1/calls/${turn.callId}/input`,
			speech("Hello?"),
		);
		expect(next.status).toBe(200);
		await next.text();
		expect(pendingWhileHeld).toBe(true); // it was queued behind the turn
	});
});

// Ruling K: a report is applied whole or not at all. Its turn's history and reportedWords change
// only after its writes succeeded, so a report that threw can be sent again and is applied in
// full (not taken for an equal no-op), and the model never sees a cut that was not stored.
describe("a report that threw is not applied, and can be sent again", () => {
	/**
	 * Turn 1 proposes save_caller_details: the server speaks the read-back and its closing
	 * question, and the proposal ends the turn (task 9). The report is the read-back alone,
	 * interrupted in the closing question: a true word-prefix that rewrites the stored text and
	 * flag and marks the read-back heard.
	 */
	async function readBackThenMore(extra: string[] = []) {
		const llm = new ScriptedLlmClient([
			{ events: [saveDetails] },
			...extra.map((text) => ({ events: say(text) })),
		]);
		const { callId, t1 } = await calls.oneTurn(
			llm,
			"I'm Ana Lima, 416 555 0123",
			CA,
		);
		// The stored read-back (task 9: no model request follows the proposal in its turn).
		const readBack = String((await calls.pending(callId))[0]?.readBack);
		expect(t1.text).toBe(`${readBack} Is that right?`); // precondition
		const report = { turn_id: t1.id, text: readBack, was_interrupted: true };
		return { callId, t1, readBack, report };
	}

	/** The report is applied in full: stored turn, read-back heard on that turn, one audit. */
	async function expectAppliedInFull(callId: string, readBack: string) {
		const rows = await calls.assistantRows(callId);
		const t1Row = rows.find((r) => r.text === readBack);
		expect(t1Row?.wasInterrupted).toBe(true);
		const [proposal] = await calls.pending(callId);
		expect(expectPresent(proposal).readBackSpokenAt).not.toBeNull();
		expect(proposal?.readBackTurnId).toBe(t1Row?.id);
		const heard = (await calls.actions(callId)).filter(
			(a) => a === "read_back_spoken",
		);
		expect(heard).toHaveLength(1);
	}

	test("a /spoken report whose first write threw is applied in full when sent again", async () => {
		const { callId, readBack, report } = await readBackThenMore();
		inject.markTurnSpoken = 1;
		const failed = await calls.spoken(
			callId,
			report.turn_id,
			report.text,
			report.was_interrupted,
		);
		expect(inject.markTurnSpoken).toBe(0);
		expect(failed.statusCode).toBe(500);
		const [untouched] = await calls.pending(callId);
		expect(untouched?.readBackSpokenAt).toBeNull();
		const again = await calls.spoken(
			callId,
			report.turn_id,
			report.text,
			report.was_interrupted,
		);
		expect(again.statusCode).toBe(204);
		await expectAppliedInFull(callId, readBack);
	});

	test("after a report that threw, the next model request shows the turn as emitted", async () => {
		const decks = "We do decks and fences. We also do roofing.";
		const llm = new ScriptedLlmClient([
			{ events: say(decks) },
			{ events: say("Okay.") },
		]);
		const { callId, t1 } = await calls.oneTurn(llm);
		inject.markTurnSpoken = 1;
		const failed = await calls.spoken(
			callId,
			t1.id,
			"We do decks and fences.",
			true,
		);
		expect(inject.markTurnSpoken).toBe(0);
		expect(failed.statusCode).toBe(500);
		expect(await calls.lastAssistant(callId)).toEqual({
			text: decks,
			was_interrupted: false,
		});
		const next = await calls.input(callId, speech("Hello?"));
		expect(next.res.statusCode).toBe(200);
		expect(assistantTexts(llm.requests[1])).toContain(decks);
		expect(JSON.stringify(llm.requests[1]?.messages)).not.toContain(
			"interrupted by caller",
		);
	});

	test("an embedded report that threw is accepted and applied in full when the next input carries it again", async () => {
		const { callId, readBack, report } = await readBackThenMore([
			"I am here.",
			"Still here.",
		]);
		inject.markTurnSpoken = 1;
		const first = await calls.input(callId, {
			...speech("Hello?"),
			spoken: report,
		});
		expect(first.res.statusCode).toBe(200);
		expect(inject.markTurnSpoken).toBe(0);
		expect(first.lines[0]).toEqual({
			type: "spoken_report_refused",
			code: "error",
		});
		const second = await calls.input(callId, {
			...speech("Are you there?"),
			spoken: report,
		});
		expect(second.res.statusCode).toBe(200);
		expect(second.lines.some((l) => l.type === "spoken_report_refused")).toBe(
			false,
		);
		expect(second.lines.some((l) => l.type === "say")).toBe(true);
		await expectAppliedInFull(callId, readBack);
	});
});
