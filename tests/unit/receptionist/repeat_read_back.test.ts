// Wave 2 task 11 (review focus 2): every model-path turn of a speech or keypad input that ends
// with an action still pending ends with that action's read-back, said again by code
// (`read_back_repeated`). A "yes" over a read-back the caller did not hear to the end commits
// nothing; the repetition, once heard to the end, can be agreed by voice (addition B). A turn
// that proposes again, ends the call, or has nothing pending repeats nothing. Task 13 bounds the
// repetition (two unheard code prompts close the action); until then it is one repetition per
// caller input, bounded by the per-call caps.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { expectPresent } from "../../support/narrow.js";
import { contactRows, reply } from "./confirmation_flow_support.js";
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
	PROPOSED_BODY,
	READ_BACK_NEVER_HEARD,
	reask,
	TOOL,
	tailOf,
	tasksOf,
	UNCONFIRMED_BODY,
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
		expect(expectPresent(open).id).not.toBe(call.actionId); // the model proposed again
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

// Task 13 (R2-W2-C1, part 1): repetition is bounded. A code prompt (repetition, re-ask or keypad
// prompt) the transport did not report heard to the end counts against the pending action; at
// limits.unheard_prompts_before_close (default 2) the next input closes the action (expired),
// audits read_back_never_heard, tells the model and (ruling K) raises the review task at once for
// details, storing no value until the call ends. A heard prompt resets the count; the proposal's own read-back
// (a tool prompt) does not count.
describe("repetition is bounded (task 13)", () => {
	test("after two unheard repetitions the action is closed, the model is told, and the task is raised", async () => {
		// no reports at all; proposal; "Yes." x3 with model steps; limits.unheard_prompts_before_close 2
		const call = await proposingCall([
			saveDetails(),
			{ events: say("Sorry, one moment.") },
			{ events: say("Sorry, one moment.") },
			{ events: say("I'll pass your details to the team.") },
			{ events: say("We're open nine to five.") },
		]);
		h = call.h;
		const { content } = call;
		const id = call.actionId;
		await reply(h, "Yes.");
		await reply(h, "Yes.");
		// The path ran: two code repetitions so far, both unheard, and the action still open.
		expect(await auditCount(h, "read_back_repeated")).toBe(2);
		expect((await actionRow(h, id)).status).toBe("proposed");
		expect(await auditActions(h)).not.toContain("read_back_never_heard");
		const lastEvents = await reply(h, "Yes.");
		expect((await actionRow(h, id)).status).toBe("expired");
		expect((await actionRow(h, id)).result).toMatchObject({
			closed_by: "system",
			verdict: "expired",
		});
		expect(await auditActions(h)).toContain("read_back_never_heard");
		expect(
			(await audits(h, "read_back_never_heard")).map((a) => a.data),
		).toEqual([{ tool_name: TOOL }]);
		const lastRequestText = JSON.stringify(
			h.scripted.requests.at(-1)?.messages,
		);
		expect(lastRequestText).toContain("could not be confirmed with the caller");
		expect(userTexts(h.scripted.requests.at(-1))).toContain(
			READ_BACK_NEVER_HEARD(TOOL),
		);
		expect(said(lastEvents)).not.toContain(content);
		expect(said(lastEvents).join(" ")).not.toContain(NAME_SENTENCE);
		expect(said(lastEvents)).toEqual(["I'll pass your details to the team."]);
		// Ruling K: the task at once, and no value stored before the call ends.
		expect(await tasksOf(h)).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: "Review unconfirmed caller details",
				body: UNCONFIRMED_BODY,
			}),
		]);
		expect(await contactRows(h)).toEqual([]);
		// Bounded: no third repetition, and the call carries on.
		expect(await auditCount(h, "read_back_repeated")).toBe(2);
		const after = await reply(h, "What are your hours?");
		expect(said(after)).toEqual(["We're open nine to five."]);
		expect(await auditCount(h, "read_back_repeated")).toBe(2);
		expect(await auditCount(h, "read_back_never_heard")).toBe(1);
		expect(h.scripted.requests).toHaveLength(5);
		const actionsNow = await auditActions(h);
		expect(actionsNow).not.toContain("action_committed");
		expect(actionsNow).not.toContain("reply_checked");
		expect(await contactRows(h)).toEqual([]); // still nothing before the end
		// The call end stores the details unverified, once; the one task now says so.
		await h.session.end("caller_hangup");
		expect(await auditCount(h, "contact_details_saved_unverified")).toBe(1);
		const [contact] = await contactRows(h);
		expect(contact?.fullName).toBe("Ana Lima");
		expect(contact?.phoneVerifiedAt).toBeNull();
		expect((await tasksOf(h)).map((t) => [t.title, t.body])).toEqual([
			["Review unconfirmed caller details", PROPOSED_BODY],
		]);
	});

	test("a heard prompt resets the count", async () => {
		// one unheard repetition, then a heard one, then one unheard: not closed
		const call = await proposingCall(
			[
				saveDetails(),
				{ events: say("One moment.") },
				{ events: say("Sure.") },
				{ events: say("Take your time.") },
				{ events: say("Okay.") },
				{ events: say("Alright.") },
			],
			{ judge: ["unclear"] },
		);
		h = call.h;
		const id = call.actionId;
		await reply(h, "Yes."); // repetition 1, unheard
		await played(h, await reply(h, "Hmm.")); // repetition 2, heard to the end: awaited
		expect(await auditCount(h, "reply_awaited")).toBe(1);
		await reply(h, "What do you mean?"); // checked unclear: re-asked, unheard
		expect(await auditCount(h, "read_back_reasked")).toBe(1);
		await reply(h, "Hmm."); // one unheard prompt since the heard one
		expect((await actionRow(h, id)).status).toBe("proposed");
		expect(await auditActions(h)).not.toContain("read_back_never_heard");
		// Positive control: one more unheard prompt reaches the limit.
		await reply(h, "Hmm.");
		expect((await actionRow(h, id)).status).toBe("expired");
		expect(await auditCount(h, "read_back_never_heard")).toBe(1);
	});

	test("the original proposal's read-back does not count", async () => {
		// proposal unheard, one unheard repetition: not closed
		const call = await proposingCall([
			saveDetails(),
			{ events: say("One moment.") },
			{ events: say("Sure.") },
			{ events: say("Okay.") },
		]);
		h = call.h;
		const id = call.actionId;
		await reply(h, "Yes.");
		await reply(h, "Yes.");
		expect(await auditCount(h, "read_back_repeated")).toBe(2);
		expect((await actionRow(h, id)).status).toBe("proposed");
		expect(await auditActions(h)).not.toContain("read_back_never_heard");
		// Positive control: the second unheard repetition reaches the limit.
		await reply(h, "Yes.");
		expect((await actionRow(h, id)).status).toBe("expired");
		expect(await auditCount(h, "read_back_never_heard")).toBe(1);
	});
});
