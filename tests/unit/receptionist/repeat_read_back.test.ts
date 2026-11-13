// Wave 2 task 11 (review focus 2): every model-path turn of a speech or keypad input that ends
// with an action still pending ends with that action's read-back, said again by code
// (`read_back_repeated`). A "yes" over a read-back the caller did not hear to the end commits
// nothing; the repetition, once heard to the end, can be agreed by voice (addition B). A turn
// that proposes again, ends the call, or has nothing pending repeats nothing. Task 13 bounds the
// repetition (two unheard code prompts close the action); until then it is one repetition per
// caller input, bounded by the per-call caps.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { reply } from "./confirmation_flow_support.js";
import {
	actionRow,
	audits,
	NAME_SENTENCE,
	proposedRows,
	proposingCall,
	report,
	saveDetails,
} from "./one_pending_support.js";
import {
	auditCount,
	coreOn,
	drain,
	NOTHING_SAVED,
	reask,
	TOOL,
	tailOf,
	userTexts,
} from "./reask_support.js";
import {
	actions,
	auditActions,
	collect,
	type Harness,
	openSession,
	played,
	said,
	tools,
	turnIdOf,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** Nothing was committed or stored for the action. */
async function expectNothingCommitted(actionId: string): Promise<void> {
	if (h === undefined) throw new Error("no harness");
	expect(await auditActions(h)).not.toContain("action_committed");
	expect((await actionRow(h, actionId)).status).toBe("proposed");
}

describe("the pending read-back is repeated by code (task 11, review focus 2)", () => {
	test("the model spoke after the read-back: a yes commits nothing and the read-back is repeated", async () => {
		const call = await proposingCall(
			[
				saveDetails(),
				{ events: say("We open at eight.") },
				{ events: say("Sure.") },
			],
			{ judge: ["unclear"] },
		);
		h = call.h;
		await played(h, call.events); // the read-back was heard
		const answered = await reply(h, "What are your hours?");
		expect(await auditCount(h, "reply_checked")).toBe(1); // checked and kept
		expect(said(answered)[0]).toBe("We open at eight.");
		// The turn is reported interrupted after the model's words: the re-ask was not heard.
		expect(
			await report(h, turnIdOf(answered), "We open at eight.", true),
		).toEqual({ ok: true });
		const lastEvents = await reply(h, "Yes.");
		await expectNothingCommitted(call.actionId);
		expect(h.scripted.requests).toHaveLength(3); // the "Yes." went to the model
		expect(said(lastEvents)[0]).toBe("Sure.");
		expect(tailOf(lastEvents, reask(call.content))).toBe(reask(call.content));
		const nextRequestEvents = userTexts(h.scripted.requests[2]);
		expect(nextRequestEvents).toContain(NOTHING_SAVED);
		expect((await audits(h, "read_back_repeated")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL },
		]);
	});

	test("a yes over an interrupted read-back commits nothing; the read-back is repeated", async () => {
		const call = await proposingCall([
			saveDetails(),
			{ events: say("Sorry, let me repeat that.") },
			{ events: say("Anything else?") },
		]);
		h = call.h;
		// Interrupted after the first words of the read-back: not heard, nothing awaited.
		expect(await report(h, call.turnId, "I have your name", true)).toEqual({
			ok: true,
		});
		const events = await reply(h, "Yes.");
		await expectNothingCommitted(call.actionId);
		expect(await auditActions(h)).not.toContain("reply_checked");
		expect(h.judge.requests).toHaveLength(0);
		expect(userTexts(h.scripted.requests[1])).toContain(NOTHING_SAVED);
		expect(said(events)[0]).toBe("Sorry, let me repeat that.");
		expect(tailOf(events, reask(call.content))).toBe(reask(call.content));
		expect(await auditCount(h, "read_back_repeated")).toBe(1);
		// Addition B: the repetition starts with the stored read-back, so a report to the end
		// makes the action awaited, and a plain "Yes." then commits by voice.
		await played(h, events);
		expect(await auditCount(h, "reply_awaited")).toBe(1);
		expect(await auditActions(h)).not.toContain("prompt_unmatched");
		await reply(h, "Yes.");
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		expect((await audits(h, "action_committed"))[0]?.data).toMatchObject({
			confirmed_by: "voice",
		});
	});

	test("a model that proposes again in the turn suppresses the repetition", async () => {
		const OTHER = { full_name: "Bo Testfake", phone: "416 555 0177" };
		const call = await proposingCall([
			saveDetails(),
			tools({ id: "s2", name: "save_caller_details", args: OTHER }),
		]);
		h = call.h;
		const events = await reply(h, "Sorry, it's Bo Testfake, 416 555 0177.");
		const [open] = await proposedRows(h);
		expect(open?.id).not.toBe(call.actionId); // the model proposed again
		const text = said(events).join(" ");
		// One read-back at the end, the new one; the old one is not said again.
		expect(text).toBe(reask(open?.readBack ?? "missing"));
		expect(text).not.toContain(NAME_SENTENCE);
		expect(await auditActions(h)).not.toContain("read_back_repeated");
	});

	test("no repetition when nothing is pending", async () => {
		h = await openSession({ steps: [{ events: say("We open at eight.") }] });
		await collect(h.session.greet());
		const events = await reply(h, "What are your hours?");
		expect(h.scripted.requests).toHaveLength(1); // the model path ran
		expect(said(events)).toEqual(["We open at eight."]);
		expect(said(events).join(" ")).not.toContain("Is that right?");
		expect(await auditActions(h)).not.toContain("read_back_repeated");
	});

	test("no repetition when the model ended the call in the turn", async () => {
		const call = await proposingCall([
			saveDetails(),
			{
				events: [
					{
						type: "tool_call",
						id: "e1",
						name: "end_call",
						arguments: { reason: "caller_request" },
					},
					{ type: "done" },
				],
			},
		]);
		h = call.h;
		const events = await reply(h, "I have to go, bye.");
		expect(actions(events)).toContain("hangup"); // the turn ended
		expect(said(events).join(" ")).not.toContain(NAME_SENTENCE);
		expect(await auditActions(h)).not.toContain("read_back_repeated");
		expect((await proposedRows(h)).map((r) => r.id)).toEqual([call.actionId]);
	});

	test("a keypad turn on the model path ends with the repetition too", async () => {
		const call = await proposingCall([
			saveDetails(),
			{ events: say("Please say yes or no.") },
		]);
		h = call.h;
		const events = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "5" }),
		);
		expect(said(events)[0]).toBe("Please say yes or no.");
		expect(tailOf(events, reask(call.content))).toBe(reask(call.content));
		expect(await auditCount(h, "read_back_repeated")).toBe(1);
	});
});

// Addition B: when emitPrompt fails closed (its text does not start with the content) it audits
// `prompt_unmatched` `{source}`, never the text; the session's own code prompts never do.
describe("a code prompt that does not start with its content (addition B)", () => {
	test("is audited prompt_unmatched with its source only, and sets no prompt", async () => {
		const call = await proposingCall([saveDetails()]);
		h = call.h;
		const core = coreOn(h);
		const turn = core.beginTurn();
		const text = `Just to be sure. ${reask(call.content)}`;
		expect(
			await drain(
				core.emitPrompt(turn, {
					action_id: call.actionId,
					content: call.content,
					text,
					source: "code",
				}),
			),
		).toEqual(["Just to be sure.", ...said(call.events)]);
		expect(turn.promptFor).toBeUndefined();
		expect((await audits(h, "prompt_unmatched")).map((a) => a.data)).toEqual([
			{ source: "code" },
		]);
	});
});
