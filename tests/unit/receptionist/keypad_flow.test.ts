// Wave 2 task 12 (K-05; review focus 3, second part): a keypad digit decides only the action
// whose read-back was reported heard to the end and is awaited (the reply gate of task 10). 1
// commits through confirmAndCommit (source dtmf) and code speaks the outcome; 2 closes the action
// declined by dtmf; with nothing awaited, 1 or 2 commits and declines nothing, and the model is
// told that nothing was saved. Card path, both orders and the same instant: keypad_flow_guards.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { latestHeard } from "../../../src/services/pending_actions.js";
import { expectPresent } from "../../support/narrow.js";
import {
	awaitedCall,
	contactRows,
	coreOf,
	EVENT_TEXT,
	lastUserText,
	reply,
	SAVED_LINE,
} from "./confirmation_flow_support.js";
import {
	DECISIONS,
	expectAwaited,
	expectKeyThenNothingSaved,
	NOTHING_SAVED,
	outcomeOf,
	press,
	spiedRegistry,
} from "./keypad_flow_support.js";
import {
	actionRow,
	audits,
	CA,
	proposedRows,
	proposingCall,
	report,
	saveDetails,
} from "./one_pending_support.js";
import { KEYPAD_WORDS, TOOL, userTexts } from "./reask_support.js";
import {
	actions,
	auditActions,
	type Harness,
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

const BEA = { full_name: "Bea Moss", phone: "416 555 0199" };

async function expectNoDecision(harness: Harness): Promise<void> {
	const recorded = await auditActions(harness);
	for (const absent of DECISIONS)
		expect(recorded, absent).not.toContain(absent);
}

function firstSentence(text: string): string {
	const splitter = new SentenceSplitter();
	return [...splitter.push(text), ...splitter.flush()][0] ?? "";
}

describe("keypad on the awaited, heard read-back (task 12)", () => {
	test("keypad 1 on the awaited, heard read-back commits by dtmf", async () => {
		const call = await awaitedCall([{ events: say("Anything else?") }]);
		h = call.h;
		await expectAwaited(h, call.actionId);
		const events = await press(h, "1");
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("confirmed");
		expect(row.result).toMatchObject({ status: "ok" });
		const committed = await audits(h, "action_committed");
		expect(committed).toHaveLength(1);
		expect(committed[0]?.data).toMatchObject({
			tool_name: TOOL,
			status: "ok",
			confirmed_by: "dtmf",
		});
		const [contact] = await contactRows(h);
		expect(expectPresent(contact).phoneVerifiedAt).not.toBeNull();
		// Addition B: the outcome is spoken by code, then the model answers.
		expect(said(events)).toEqual([SAVED_LINE, "Anything else?"]);
		// The model is told the outcome by the task-10 event; it is never asked to tell it.
		const request = h.scripted.requests[1];
		expect(outcomeOf(lastUserText(request)).status).toBe("ok");
		expect(JSON.stringify(request?.messages)).not.toContain(
			"outcome_to_tell_caller",
		);
		expect(userTexts(request)).not.toContain(NOTHING_SAVED);
		// The keypad decided, not the reply check.
		expect(await audits(h, "reply_checked")).toEqual([]);
		expect(h.judge.requests).toHaveLength(0);
	});

	test("keypad 2 closes it declined by dtmf", async () => {
		const call = await awaitedCall([{ events: say("What should I change?") }]);
		h = call.h;
		await expectAwaited(h, call.actionId);
		const events = await press(h, "2");
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("declined");
		expect(row.result).toEqual({ closed_by: "caller", verdict: "declined" });
		expect((await audits(h, "action_declined")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL, by: "dtmf" },
		]);
		const recorded = await auditActions(h);
		for (const absent of [
			"action_confirmed",
			"action_committed",
			"action_refused",
			"action_superseded",
		])
			expect(recorded, absent).not.toContain(absent);
		expect(lastUserText(h.scripted.requests[1])).toBe(
			EVENT_TEXT.declined_by_caller(TOOL),
		);
		// Nothing is pending any more, so nothing is repeated.
		expect(said(events)).toEqual(["What should I change?"]);
		expect(await contactRows(h)).toEqual([]);
	});

	test("keypad 1 with nothing awaited commits nothing and tells the model", async () => {
		const { registry, commits } = spiedRegistry();
		// The read-back is never reported played: nothing is heard, so nothing is awaited.
		const call = await proposingCall(
			[saveDetails(), { events: say("Let me read that again.") }],
			{ registry },
		);
		h = call.h;
		const before = await actionRow(h, call.actionId);
		expect(before.status).toBe("proposed");
		expect(before.readBackSpokenAt).toBeNull();
		expect(coreOf(h).awaitingReplyFor).toBeUndefined();
		const events = await press(h, "1");
		expect(commits).not.toHaveBeenCalled();
		await expectNoDecision(h);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		// The path ran: the key reached the model, followed by the nothing-saved event.
		expect(h.scripted.requests).toHaveLength(2);
		expectKeyThenNothingSaved(h.scripted.requests[1], "1");
		// Then code repeats the pending read-back after the model's answer.
		expect(said(events)[0]).toBe("Let me read that again.");
		expect(said(events).join(" ")).toContain(call.content);
		expect(await audits(h, "read_back_repeated")).toHaveLength(1);
		expect(await contactRows(h)).toEqual([]);
	});

	test("keypad 1 after the model spoke commits nothing", async () => {
		const { registry, commits } = spiedRegistry();
		const call = await awaitedCall(
			[{ events: say("We're closed Saturdays.") }, { events: say("Okay.") }],
			{ registry, judge: ["unclear"] },
		);
		h = call.h;
		await expectAwaited(h, call.actionId);
		// The model answers the unclear reply; the caller cuts the turn off right after the
		// model's words, so the re-ask is not heard: the wait ended with the model's turn.
		const spoke = await reply(h, "Are you open Saturday?");
		expect(said(spoke)[0]).toBe("We're closed Saturdays.");
		expect(
			await report(h, turnIdOf(spoke), "We're closed Saturdays.", true),
		).toEqual({ ok: true });
		// Still heard by an earlier turn and still the latest heard, but not awaited: a gate on
		// latestHeard alone would commit here.
		expect((await latestHeard(h.services, h.session.callId))?.id).toBe(
			call.actionId,
		);
		expect(coreOf(h).awaitingReplyFor).toBeUndefined();
		const events = await press(h, "1");
		expect(commits).not.toHaveBeenCalled();
		await expectNoDecision(h);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		expectKeyThenNothingSaved(h.scripted.requests[2], "1");
		expect(said(events)[0]).toBe("Okay.");
		expect(await contactRows(h)).toEqual([]);
	});

	test("a voice yes then keypad 1: one commit; the key is a no-op", async () => {
		const { registry, commits } = spiedRegistry();
		const call = await awaitedCall(
			[{ events: say("Anything else?") }, { events: say("You're all set.") }],
			{ registry },
		);
		h = call.h;
		const yes = await reply(h, "Yes.");
		expect(said(yes)).toEqual([SAVED_LINE, "Anything else?"]);
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		await played(h, yes);
		expect(coreOf(h).awaitingReplyFor).toBeUndefined();
		expect(commits).toHaveBeenCalledTimes(1);
		const key = await press(h, "1");
		// Second turn: no second commit, not even an attempt.
		expect(commits).toHaveBeenCalledTimes(1);
		const committed = await audits(h, "action_committed");
		expect(committed).toHaveLength(1);
		expect(committed[0]?.data).toMatchObject({ confirmed_by: "voice" });
		expect(await audits(h, "action_confirmed")).toHaveLength(1);
		expect(await audits(h, "action_refused")).toEqual([]);
		// The key reached the model, told that nothing was saved.
		expectKeyThenNothingSaved(h.scripted.requests[2], "1");
		expect(said(key)).toEqual(["You're all set."]);
		expect(await contactRows(h)).toHaveLength(1);
	});

	test("keypad 1# on the awaited read-back commits", async () => {
		const call = await awaitedCall([{ events: say("Anything else?") }]);
		h = call.h;
		await expectAwaited(h, call.actionId);
		const events = await press(h, "1#");
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		const committed = await audits(h, "action_committed");
		expect(committed).toHaveLength(1);
		expect(committed[0]?.data).toMatchObject({ confirmed_by: "dtmf" });
		expect(said(events)[0]).toBe(SAVED_LINE);
	});

	test("K-05: an awaited read-back superseded by an unheard one cannot be committed by keypad 1", async () => {
		const { registry, commits } = spiedRegistry();
		const call = await awaitedCall(
			[
				tools({ id: "s2", name: TOOL, args: BEA }),
				{ events: say("One moment.") },
			],
			{ registry, judge: ["unclear"] },
		);
		h = call.h;
		const a = call.actionId;
		await expectAwaited(h, a);
		// A heard; "Hmm, maybe" is unclear; in that turn the model proposes B.
		const turn = await reply(h, "Hmm, maybe");
		expect((await audits(h, "reply_checked")).map((x) => x.data)).toEqual([
			{ tool_name: TOOL, verdict: "unclear", failed: false, via: "judge" },
		]);
		const [bRow] = await proposedRows(h);
		if (bRow === undefined) throw new Error("precondition: B not proposed");
		const b = bRow.id;
		expect(b).not.toBe(a);
		// A superseded by the proposal (not by the caller); its re-ask suppressed.
		expect((await actionRow(h, a)).result).toBeNull();
		expect(await audits(h, "read_back_reasked")).toEqual([]);
		// B's read-back reported interrupted inside its content.
		const cut = firstSentence(bRow.readBack);
		expect(cut.length).toBeGreaterThan(0);
		expect(cut.length).toBeLessThan(bRow.readBack.length);
		expect(said(turn).join(" ").startsWith(bRow.readBack)).toBe(true);
		expect(await report(h, turnIdOf(turn), cut, true)).toEqual({ ok: true });
		expect((await actionRow(h, b)).readBackSpokenAt).toBeNull();
		expect(coreOf(h).awaitingReplyFor).toBeUndefined();
		const events = await press(h, "1");
		expect((await actionRow(h, a)).status).toBe("superseded");
		expect((await actionRow(h, b)).status).toBe("proposed");
		expect(await auditActions(h)).not.toContain("action_committed");
		// Neither the latest proposed (B, unheard) nor the earlier awaited (A, superseded) is
		// even tried: a gate that tries either leaves a refusal behind.
		expect(commits).not.toHaveBeenCalled();
		await expectNoDecision(h);
		expectKeyThenNothingSaved(h.scripted.requests[2], "1");
		// B is repeated by code for the caller to hear.
		expect(said(events)[0]).toBe("One moment.");
		expect(said(events).join(" ")).toContain(bRow.readBack);
		expect(await audits(h, "read_back_repeated")).toHaveLength(1);
		expect(await contactRows(h)).toEqual([]);
	});

	test("at the model-call cap, keypad 1 commits, speaks the outcome and the call closes politely", async () => {
		const call = await awaitedCall([], {
			config: { ...CA, limits: { max_model_calls_per_call: 1 } },
		});
		h = call.h;
		expect(h.scripted.requests).toHaveLength(1); // the proposal used the one model call
		const prompt = await reply(h, "Sounds good.");
		expect((await audits(h, "reply_checked"))[0]?.data).toMatchObject({
			failed: true,
			via: "cap_reached",
		});
		expect(said(prompt).join(" ")).toContain(KEYPAD_WORDS);
		await played(h, prompt);
		await expectAwaited(h, call.actionId);
		const events = await press(h, "1");
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		expect((await audits(h, "action_committed"))[0]?.data).toMatchObject({
			confirmed_by: "dtmf",
		});
		expect(said(events)).toContain("Thank you, I've saved your details.");
		expect(said(events).indexOf(SAVED_LINE)).toBeLessThan(
			said(events).length - 1,
		);
		expect(said(events).at(-1)).toBe(LINES.limit_close);
		expect((await audits(h, "limit_reached"))[0]).toMatchObject({
			data: { limit: "model_calls" },
		});
		expect(actions(events)).toContain("hangup");
		expect(h.scripted.requests).toHaveLength(1); // no model request after the cap
	});
});
