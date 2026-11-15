// Wave 2 task 8 (K-07; K-03's /spoken part): a report of what the caller heard is accepted
// only when it is a word-prefix of the text the brain emitted for that turn; reports and
// turns of one call share one lock. Embedded reports: brain_spoken_embedded.test.ts; failures
// and lock release: brain_spoken_failures.test.ts.
//
// "spoken_at" (ruling F): call_turns has no such column; "marked heard" is proved by
// pending_actions.read_back_spoken_at / read_back_turn_id and the read_back_spoken audit row.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { expectPresent } from "../../support/narrow.js";
import {
	assistantTexts,
	CA,
	gatedTurn,
	SpokenCalls,
	saveDetails,
	tracked,
	watchLocks,
} from "./brain_spoken_support.js";

const calls = new SpokenCalls();
let locks: ReturnType<typeof watchLocks>;
beforeEach(() => {
	locks = watchLocks();
});
afterEach(async () => {
	locks.restore();
	await calls.close();
});

const DECKS = "We do decks and fences. We also do roofing.";
const DETAILS_SPEECH = "I'm Ana Lima, 416 555 0123";
const scripted = (...says: string[]) =>
	new ScriptedLlmClient(says.map((text) => ({ events: say(text) })));

describe("/spoken is checked against the emitted turn", () => {
	test("a report for an unknown turn is 404 turn_not_found", async () => {
		const { callId } = await calls.oneTurn(scripted(DECKS));
		const res = await calls.spoken(callId, "turn-99", "We do decks");
		expect(res.statusCode).toBe(404);
		expect(res.json()).toEqual({ code: "turn_not_found" });
	});

	test("a report that is not a prefix is 422 spoken_not_a_prefix and changes nothing", async () => {
		const llm = scripted(DECKS, "Okay.");
		const { callId, t1 } = await calls.oneTurn(llm);
		expect(t1.text).toBe(DECKS);
		const auditsBefore = await calls.audits(callId);
		const res = await calls.spoken(callId, t1.id, "We do patios", true);
		expect(res.statusCode).toBe(422);
		expect(res.json()).toEqual({ code: "spoken_not_a_prefix" });
		expect(await calls.lastAssistant(callId)).toEqual({
			text: DECKS,
			was_interrupted: false,
		});
		expect(await calls.audits(callId)).toEqual(auditsBefore);
		// The model's history is untouched too: the next request shows the turn as emitted.
		await calls.input(callId, { kind: "speech", text: "Hello?" });
		expect(assistantTexts(llm.requests[1])).toContain(DECKS);
		expect(JSON.stringify(llm.requests[1]?.messages)).not.toContain(
			"interrupted by caller",
		);
	});

	test("a report longer than the turn is 422 spoken_not_a_prefix", async () => {
		const emitted = "We do decks and fences.";
		const { callId, t1 } = await calls.oneTurn(scripted(emitted));
		const res = await calls.spoken(
			callId,
			t1.id,
			"We do decks and fences today",
		);
		expect(res.statusCode).toBe(422);
		expect(res.json()).toEqual({ code: "spoken_not_a_prefix" });
		expect(await calls.lastAssistant(callId)).toEqual({
			text: emitted,
			was_interrupted: false,
		});
	});

	test("a report containing the dropped pre-tool sentence is 422 and the stored turn is unchanged", async () => {
		const llm = new ScriptedLlmClient([
			{
				events: [
					...say("Got it. Your details are saved.").slice(0, -1),
					saveDetails,
				],
			},
			{ events: say("") },
		]);
		const { callId, t1 } = await calls.oneTurn(llm, DETAILS_SPEECH, CA);
		// Preconditions (task 5): "Got it." went out, the sentence before the tool call did not.
		expect(t1.text.startsWith("Got it. ")).toBe(true);
		expect(t1.text).not.toContain("Your details are saved.");
		expect(await calls.actions(callId)).toContain("pre_tool_text_dropped");
		const res = await calls.spoken(
			callId,
			t1.id,
			"Got it. Your details are saved.",
		);
		expect(res.statusCode).toBe(422);
		expect(res.json()).toEqual({ code: "spoken_not_a_prefix" });
		expect(await calls.lastAssistant(callId)).toEqual({
			text: t1.text,
			was_interrupted: false,
		});
		const [proposal] = await calls.pending(callId);
		expect(proposal?.readBackSpokenAt).toBeNull();
		expect(await calls.actions(callId)).not.toContain("read_back_spoken");
	});

	test("a report sent while the turn is streaming is applied after the turn ends", async () => {
		// Ruling I: a gate instead of a wall-clock comparison across two sockets.
		const turn = await gatedTurn(calls);
		let pendingWhileHeld = false;
		let report: ReturnType<typeof tracked> | undefined;
		try {
			// The transport keeps reading /input while its /spoken call is pending.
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
		const res = await report.response;
		expect(pendingWhileHeld).toBe(true);
		expect(turn.lines.at(-1)?.type).toBe("turn_end");
		expect(res.status).toBe(204);
		// Applied after persistTurn: an earlier application would be overwritten by the full text.
		expect(await calls.lastAssistant(turn.callId)).toMatchObject({
			text: "Sure thing.",
			was_interrupted: true,
		});
	});

	test("a second, longer report for the same turn is 422 spoken_not_shorter; a shorter one is applied", async () => {
		const { callId, t1 } = await calls.oneTurn(scripted(DECKS));
		const first = await calls.spoken(
			callId,
			t1.id,
			"We do decks and fences.",
			true,
		);
		expect(first.statusCode).toBe(204);
		const longer = await calls.spoken(
			callId,
			t1.id,
			"We do decks and fences. We also",
			true,
		);
		expect(longer.statusCode).toBe(422);
		expect(longer.json()).toEqual({ code: "spoken_not_shorter" });
		expect(await calls.lastAssistant(callId)).toEqual({
			text: "We do decks and fences.",
			was_interrupted: true,
		});
		const shorter = await calls.spoken(callId, t1.id, "We do decks", true);
		expect(shorter.statusCode).toBe(204);
		expect(await calls.lastAssistant(callId)).toEqual({
			text: "We do decks",
			was_interrupted: true,
		});
	});

	test("an input while a report waits behind a turn gets 409 turn_in_progress", async () => {
		const turn = await gatedTurn(calls);
		let pendingWhileHeld = false;
		let report: ReturnType<typeof tracked> | undefined;
		let second: { status: number; body: unknown } | undefined;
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
			const r = await turn.post(`/v1/calls/${turn.callId}/input`, {
				kind: "speech",
				text: "Hello?",
			});
			second = { status: r.status, body: await r.json() };
		} finally {
			turn.open(); // never leave the turn hanging, whatever failed above
		}
		await turn.reading;
		expect(pendingWhileHeld).toBe(true); // the report waits behind the running turn
		expect(second).toEqual({ status: 409, body: { code: "turn_in_progress" } });
		expect((await report.response).status).toBe(204);
		expect(await calls.lastAssistant(turn.callId)).toEqual({
			text: "Sure thing.",
			was_interrupted: true,
		});
		// The refused input left the lock free: the next input runs.
		const third = await turn.post(`/v1/calls/${turn.callId}/input`, {
			kind: "speech",
			text: "Hello?",
		});
		expect(third.status).toBe(200);
		await third.text();
	});

	test("different punctuation is accepted", async () => {
		const { callId, t1 } = await calls.oneTurn(scripted("Sure thing."));
		const res = await calls.spoken(callId, t1.id, "sure thing");
		expect(res.statusCode).toBe(204);
		expect(await calls.lastAssistant(callId)).toEqual({
			text: "Sure thing.",
			was_interrupted: false,
		});
	});

	test("an equal repeated report is 204 and changes nothing", async () => {
		const llm = new ScriptedLlmClient([
			{ events: [saveDetails] },
			{ events: say("") },
		]);
		const { callId, t1 } = await calls.oneTurn(llm, DETAILS_SPEECH, CA);
		const first = await calls.spoken(callId, t1.id, t1.text);
		expect(first.statusCode).toBe(204);
		const [proposal] = await calls.pending(callId);
		expect(expectPresent(proposal).readBackSpokenAt).not.toBeNull();
		const before = {
			turn: await calls.lastAssistant(callId),
			pending: await calls.pending(callId),
			audits: await calls.audits(callId),
		};
		calls.fx.deps.clock.advance(1_000); // a re-application would stamp a new time
		const again = await calls.spoken(callId, t1.id, t1.text);
		expect(again.statusCode).toBe(204);
		expect(await calls.lastAssistant(callId)).toEqual(before.turn);
		expect(await calls.pending(callId)).toEqual(before.pending);
		expect(await calls.audits(callId)).toEqual(before.audits);
		const heard = before.audits.filter((a) => a.action === "read_back_spoken");
		expect(heard).toHaveLength(1);
	});
});
