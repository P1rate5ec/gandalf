// BR-3: what a transport reports just after `/end` is taken within the same grace as late input,
// and can only shorten the record. BR-5: a turn nobody reported is not stored as heard.
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import {
	CA,
	SpokenCalls,
	saveDetails,
	turnOf,
} from "./brain_spoken_support.js";

const calls = new SpokenCalls();
afterEach(() => calls.close());

const end = (callId: string) =>
	calls.post(`/v1/calls/${callId}/end`, { reason: "caller_hangup" });

describe("BR-3: reports after /end", () => {
	test("a late /spoken shortens the last turn within the grace and is refused after it", async () => {
		const llm = new ScriptedLlmClient([
			{ events: say("We do decks. We also do fences.") },
		]);
		const { callId, t1 } = await calls.oneTurn(llm);
		expect((await end(callId)).statusCode).toBe(200);
		const late = await calls.spoken(callId, t1.id, "We do decks.", true);
		expect(late.statusCode).toBe(204);
		expect(await calls.lastAssistant(callId)).toEqual({
			text: "We do decks.",
			was_interrupted: true,
		});
		const wrong = await calls.spoken(callId, t1.id, "Not that at all.", true);
		expect(wrong.statusCode).toBe(422);
		calls.fx.deps.clock.advance(61_000);
		const gone = await calls.spoken(callId, t1.id, "We", true);
		expect(gone.statusCode).toBe(410);
		expect(gone.json()).toEqual({ code: "call_ended" });
	});

	test("a read-back heard only in a report after the end is never confirmable", async () => {
		const llm = new ScriptedLlmClient([{ events: [saveDetails] }]);
		const { callId, t1 } = await calls.oneTurn(
			llm,
			"I'm Ana Lima, 416 555 0123",
			CA,
		);
		await end(callId);
		expect((await calls.spoken(callId, t1.id, t1.text)).statusCode).toBe(204);
		const [action] = await calls.pending(callId);
		expect(action?.readBackSpokenAt).toBeNull();
		expect(await calls.actions(callId)).not.toContain("read_back_spoken");
		expect(await calls.actions(callId)).not.toContain("reply_awaited");
	});

	test("a late transfer result is taken (202), recorded, and makes no model call", async () => {
		const llm = new ScriptedLlmClient([
			{
				events: [
					{
						type: "tool_call",
						id: "t1",
						name: "transfer_to_human",
						arguments: { reason: "caller_request" },
					},
				],
			},
		]);
		const { callId } = await calls.oneTurn(llm, "Get me a person please", {
			handoff: { transfer_target_e164: "+14165550188" },
		});
		await end(callId);
		const late = await calls.post(`/v1/calls/${callId}/transfer-result`, {
			result: "failed",
		});
		expect(late.statusCode).toBe(202);
		expect(late.json()).toEqual({ code: "call_ended" });
		expect(await calls.actions(callId)).toContain("transfer_failed");
		expect(llm.requests).toHaveLength(1);
		calls.fx.deps.clock.advance(61_000);
		const gone = await calls.post(`/v1/calls/${callId}/transfer-result`, {
			result: "failed",
		});
		expect(gone.statusCode).toBe(410);
	});

	test("a call this brain never knew is still 404 for both", async () => {
		const { callId } = await calls.oneTurn(
			new ScriptedLlmClient([{ events: say("Hi.") }]),
		);
		const id = `${callId.slice(0, -4)}ffff`;
		expect((await calls.spoken(id, "turn-1", "Hi.")).statusCode).toBe(404);
		const res = await calls.post(`/v1/calls/${id}/transfer-result`, {
			result: "failed",
		});
		expect(res.statusCode).toBe(404);
	});
});

describe("BR-5: a turn nobody reported", () => {
	test("is stored as not confirmed heard, until a report says what was heard", async () => {
		const llm = new ScriptedLlmClient([
			{ events: say("One.") },
			{ events: say("Two.") },
		]);
		const { callId, t1 } = await calls.oneTurn(llm);
		const heard = async () =>
			(await calls.assistantRows(callId)).map(
				(r) => (r.metrics as { heard?: string } | null)?.heard,
			);
		expect(await heard()).toEqual(["unconfirmed", "unconfirmed"]);
		await calls.spoken(callId, t1.id, t1.text);
		const second = await calls.input(callId, { kind: "speech", text: "And?" });
		expect(turnOf(second.lines).text).toBe("Two.");
		await end(callId);
		expect(await heard()).toEqual(["unconfirmed", "reported", "unconfirmed"]);
	});
});
