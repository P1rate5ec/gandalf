// Wave 2 task 8, coordinator's addition B (carried in from task 4's review): what the next
// model request shows when an interrupted /spoken report ends inside a tool's spoken segment
// and no later model message exists in that turn. A tool message cannot carry the
// "[interrupted by caller]" marker; heard_in_full is the model's signal.
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import {
	CA,
	SpokenCalls,
	saveDetails,
	toolMessage,
} from "./brain_spoken_support.js";

const calls = new SpokenCalls();
afterEach(() => calls.close());

const DETAILS_SPEECH = "I'm Ana Lima, 416 555 0123";

describe("an interrupted report inside a tool's spoken segment", () => {
	async function readBackTurn() {
		const llm = new ScriptedLlmClient([
			{ events: [saveDetails] },
			{ events: say("Okay.") },
		]);
		const { callId, t1 } = await calls.oneTurn(llm, DETAILS_SPEECH, CA);
		// Precondition: every emitted word of the turn is the tool's spoken segment (the stored
		// read-back and its closing question; task 9: no model request follows in the turn).
		const [proposal] = await calls.pending(callId);
		expect(t1.text).toBe(`${proposal?.readBack} Is that right?`);
		return { llm, callId, t1, proposal };
	}

	test("(1) a report that stops part-way through the segment shows the words heard and heard_in_full false", async () => {
		const { llm, callId, t1 } = await readBackTurn();
		const heard = t1.text.split(/\s+/).slice(0, 4).join(" ");
		expect((await calls.spoken(callId, t1.id, heard, true)).statusCode).toBe(
			204,
		);
		await calls.input(callId, { kind: "speech", text: "Hello?" });
		const msg = toolMessage(llm.requests[1], "save_caller_details");
		expect(msg.spoken_to_caller_by_system).toBe(heard);
		expect(msg.heard_in_full).toBe(false);
	});

	test("(2) a report covering every emitted word leaves the tool message as it was, with no marker", async () => {
		// Ruling E: a segment heard in full is restored as it was (no heard_in_full key);
		// only a segment cut short gets heard_in_full: false.
		const { llm, callId, t1, proposal } = await readBackTurn();
		// The tool message as the loop first wrote it (task 9: no request shows it before the
		// report any more, so it is written out here).
		const before = {
			status: "needs_confirmation",
			// Task 10: proposeAction returns the confirmation id only (no confirmation_mode).
			data: { confirmation_id: proposal?.id },
			spoken_to_caller_by_system: t1.text,
		};
		expect((await calls.spoken(callId, t1.id, t1.text, true)).statusCode).toBe(
			204,
		);
		// Task 11 (ruling I): the full report makes the read-back awaited, so a spoken reply would
		// be checked (and a failed check has no model round); a non-decisive keypad input always
		// has one.
		await calls.input(callId, { kind: "dtmf", digits: "5" });
		const msg = toolMessage(llm.requests[1], "save_caller_details");
		expect(msg).toEqual(before);
		expect(msg.spoken_to_caller_by_system).toBe(t1.text);
		expect(msg.heard_in_full).not.toBe(false);
		expect(JSON.stringify(llm.requests[1]?.messages)).not.toContain(
			"interrupted by caller",
		);
	});
});
