// Wave 2 task 11, coordinator's additions B and C: the caller always has a way forward after a
// code prompt. Every code prompt (re-ask, keypad prompt, failure path) starts with the stored
// read-back, so a report that reaches the end of its content makes the action awaited (no
// `prompt_unmatched`), and the caller can then agree by voice; keypad 1 works too. Outside
// normal mode (spool) no read-back is re-asked or repeated: the call's own capture takes over.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { ReplyJudgeStep } from "../../../src/adapters/reply_judge/scripted.js";
import { awaitedCall, coreOf, reply } from "./confirmation_flow_support.js";
import { expectKeyThenNothingSaved } from "./keypad_flow_support.js";
import { actionRow, audits, NAME_SENTENCE } from "./one_pending_support.js";
import {
	actionsOf,
	auditCount,
	COLLECT_ONE_DIGIT,
	failurePrompt,
	KEYPAD_WORDS,
	keypad,
	reask,
	TOOL,
	tailOf,
} from "./reask_support.js";
import {
	auditActions,
	collect,
	type Harness,
	played,
	said,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const VOICE_YES = {
	tool_name: TOOL,
	verdict: "agreed",
	failed: false,
	via: "plain",
};

/** The action was committed by the caller's voice (the reply check), once. */
async function expectCommittedByVoice(actionId: string): Promise<void> {
	if (h === undefined) throw new Error("no harness");
	expect((await actionRow(h, actionId)).status).toBe("confirmed");
	const committed = await audits(h, "action_committed");
	expect(committed).toHaveLength(1);
	expect(committed[0]?.data).toMatchObject({ confirmed_by: "voice" });
	expect((await audits(h, "reply_checked")).at(-1)?.data).toEqual(VOICE_YES);
}

/** Two unclear replies: the first is re-asked (heard), the second gets the keypad prompt. */
async function keypadPrompted(
	later: Parameters<typeof awaitedCall>[0],
	moreJudge: ReplyJudgeStep[] = [],
) {
	const call = await awaitedCall(
		[{ events: say("Take your time.") }, { events: say("No rush.") }, ...later],
		{ judge: ["unclear", "unclear", ...moreJudge] },
	);
	h = call.h;
	await played(h, await reply(h, "What day is it?"));
	const events = await reply(h, "Hmm");
	expect(tailOf(events, keypad(call.content))).toBe(keypad(call.content));
	expect(actionsOf(events)).toContainEqual(COLLECT_ONE_DIGIT);
	return { call, events };
}

describe("every code prompt can be answered (additions B and C)", () => {
	test("a re-ask heard to the end can be agreed by voice", async () => {
		const call = await awaitedCall(
			[{ events: say("Take your time.") }, { events: say("Anything else?") }],
			{ judge: ["unclear"] },
		);
		h = call.h;
		const events = await reply(h, "What happens next?");
		expect(tailOf(events, reask(call.content))).toBe(reask(call.content));
		await played(h, events);
		expect(await auditCount(h, "reply_awaited")).toBe(2);
		expect(await auditActions(h)).not.toContain("prompt_unmatched");
		await reply(h, "Yes.");
		await expectCommittedByVoice(call.actionId);
		expect(h.judge.requests).toHaveLength(1); // only the first reply's
	});

	test("after the keypad prompt, keypad 1 commits", async () => {
		const { call, events } = await keypadPrompted([{ events: say("Saved.") }]);
		if (h === undefined) throw new Error("no harness");
		// Task 12: the key commits only a prompt heard to the end of its content (awaited).
		await played(h, events);
		const after = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		expect((await audits(h, "action_committed"))[0]?.data).toMatchObject({
			confirmed_by: "dtmf",
		});
		// Nothing is pending any more, so nothing is repeated.
		expect(said(after).join(" ")).not.toContain(NAME_SENTENCE);
	});

	// Task 12 (ruling E): the mirror. The keypad prompt is never reported played, so nothing is
	// awaited: the key commits nothing and the model is told that nothing was saved.
	test("after the keypad prompt not reported played, keypad 1 commits nothing", async () => {
		const { call } = await keypadPrompted([{ events: say("Okay.") }]);
		if (h === undefined) throw new Error("no harness");
		expect(coreOf(h).awaitingReplyFor).toBeUndefined();
		await collect(h.session.handleInput({ kind: "dtmf", digits: "1" }));
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		const recorded = await auditActions(h);
		for (const absent of [
			"action_confirmed",
			"action_committed",
			"action_refused",
		])
			expect(recorded, absent).not.toContain(absent);
		expectKeyThenNothingSaved(h.scripted.requests.at(-1), "1");
	});

	test("after the keypad prompt was heard, a spoken yes commits by voice", async () => {
		const { call, events } = await keypadPrompted([
			{ events: say("Anything else?") },
		]);
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		expect(await auditCount(h, "reply_awaited")).toBe(3);
		expect(await auditActions(h)).not.toContain("prompt_unmatched");
		await reply(h, "Yes.");
		await expectCommittedByVoice(call.actionId);
	});

	// Addition C: a caller who keeps answering unclearly after a heard keypad prompt is asked
	// for the keypad again each turn. Nothing commits; the loop is one prompt per caller input,
	// bounded only by the per-call caps (max_turns, call minutes, model calls) until Task 13.
	test("after the keypad prompt, a further unclear reply asks for the keypad again", async () => {
		const { call, events } = await keypadPrompted(
			[{ events: say("Sure.") }],
			["unclear"],
		);
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		const again = await reply(h, "Hmm, not sure.");
		expect(await auditCount(h, "reply_checked")).toBe(3);
		expect(tailOf(again, keypad(call.content))).toBe(keypad(call.content));
		expect(await auditCount(h, "read_back_keypad_prompted")).toBe(2);
		expect(await auditCount(h, "read_back_reasked")).toBe(1);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
	});

	test("after the failure path's keypad prompt was heard, a spoken yes commits without the judge", async () => {
		const call = await awaitedCall([{ events: say("Anything else?") }], {
			judge: [{ fail: true }],
		});
		h = call.h;
		const events = await reply(h, "Hmm maybe.");
		expect(tailOf(events, failurePrompt(call.content))).toBe(
			failurePrompt(call.content),
		);
		await played(h, events);
		expect(await auditCount(h, "reply_awaited")).toBe(2);
		expect(await auditActions(h)).not.toContain("prompt_unmatched");
		await reply(h, "Yes.");
		await expectCommittedByVoice(call.actionId);
		expect(h.judge.requests).toHaveLength(1); // the failed one only
	});
});

describe("outside normal mode nothing is re-asked or repeated (addition C)", () => {
	test("spool mode: the caller hears the spool lines, never the read-back again, and the lead is spooled", async () => {
		const call = await awaitedCall([]);
		h = call.h;
		h.outage.goDown();
		const first = await reply(h, "Hmm, what was that?");
		expect(coreOf(h).mode).toBe("spool");
		const second = await reply(h, "My name is Ana Lima.");
		for (const events of [first, second]) {
			expect(said(events).length).toBeGreaterThan(0);
			expect(said(events).join(" ")).not.toContain(NAME_SENTENCE);
			expect(said(events).join(" ")).not.toContain(KEYPAD_WORDS);
		}
		expect(h.judge.requests).toHaveLength(0);
		expect(h.scripted.requests).toHaveLength(1); // the proposal's only
		await h.session.end("caller_hangup");
		expect(h.spool.records.length).toBeGreaterThan(0);
		h.outage.goUp();
	});
});
