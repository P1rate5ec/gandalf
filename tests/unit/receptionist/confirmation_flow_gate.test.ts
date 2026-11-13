// Wave 2 task 10, fix round 1 (security review, mutation M1): the `turn.awaitingAtStart` half
// of the reply gate. A heard, still-proposed action is NOT enough for a reply: the wait is
// consumed by the next turn, whatever it is, so a later "Yes." (answering something else) goes
// to the model and never commits a stale read-back. Each test first shows that `latestHeard`
// still returns the action, so only `awaitingAtStart` stands between the "Yes." and a commit.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { latestHeard } from "../../../src/services/pending_actions.js";
import {
	type AwaitedCall,
	awaitedCall,
	contactRows,
	lastUserText,
	reply,
} from "./confirmation_flow_support.js";
import { actionRow, audits } from "./one_pending_support.js";
import { auditActions, collect, type Harness, said } from "./support.js";

const TOOL = "save_caller_details";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** Precondition: the action is still proposed, heard, and the call's latest heard one. */
async function expectStillLatestHeard(call: AwaitedCall): Promise<void> {
	const row = await actionRow(call.h, call.actionId);
	expect(row.status).toBe("proposed");
	expect(row.readBackSpokenAt).not.toBeNull();
	expect((await latestHeard(call.h.services, call.h.session.callId))?.id).toBe(
		call.actionId,
	);
}

/** The "Yes." reached the model as the caller's turn, and nothing was decided by code. */
async function expectYesWentToModelAndNothingCommitted(
	call: AwaitedCall,
	checkedBefore: unknown[],
): Promise<void> {
	const harness = call.h;
	expect(lastUserText(harness.scripted.requests.at(-1))).toBe("Yes.");
	expect((await audits(harness, "reply_checked")).map((a) => a.data)).toEqual(
		checkedBefore,
	);
	expect((await actionRow(harness, call.actionId)).status).toBe("proposed");
	const actions = await auditActions(harness);
	expect(actions).not.toContain("action_confirmed");
	expect(actions).not.toContain("action_committed");
	expect(await contactRows(harness)).toEqual([]);
}

const KEPT = {
	tool_name: TOOL,
	verdict: "unclear",
	failed: false,
	via: "judge",
};

describe("a wait is consumed by the next turn (task 10, fix round 1)", () => {
	test("a kept reply, then yes on the next turn, commits nothing", async () => {
		const call = await awaitedCall(
			[{ events: say("Take your time.") }, { events: say("Okay, noted.") }],
			{ judge: ["unclear"] },
		);
		h = call.h;
		const kept = await reply(h, "Hmm, let me think.");
		// Ruling K: the first reply WAS checked and kept; the model answered it.
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			KEPT,
		]);
		expect(said(kept)).toEqual(["Take your time."]);
		await expectStillLatestHeard(call);
		const events = await reply(h, "Yes.");
		expect(said(events)).toEqual(["Okay, noted."]);
		expect(h.scripted.requests).toHaveLength(3);
		expect(h.judge.requests).toHaveLength(1);
		await expectYesWentToModelAndNothingCommitted(call, [KEPT]);
	});

	test("a kept reply, a silence turn, then yes commits nothing", async () => {
		const call = await awaitedCall(
			[{ events: say("Take your time.") }, { events: say("Okay, noted.") }],
			{ judge: ["unclear"] },
		);
		h = call.h;
		await reply(h, "Hmm, let me think.");
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			KEPT,
		]);
		// The silence turn is answered by code (a re-prompt), not by the model.
		const quiet = await collect(h.session.handleInput({ kind: "silence" }));
		expect(said(quiet).length).toBeGreaterThan(0);
		expect(h.scripted.requests).toHaveLength(2);
		await expectStillLatestHeard(call);
		await reply(h, "Yes.");
		expect(h.scripted.requests).toHaveLength(3);
		await expectYesWentToModelAndNothingCommitted(call, [KEPT]);
	});

	test("a keypad turn that is not 1 or 2 consumes the wait: a later yes is not checked", async () => {
		const call = await awaitedCall([
			{ events: say("Please say yes or no.") },
			{ events: say("Okay, noted.") },
		]);
		h = call.h;
		await collect(h.session.handleInput({ kind: "dtmf", digits: "5" }));
		// Ruling K: the keypad path ran (its event reached the model) and kept the action.
		expect(lastUserText(h.scripted.requests[1])).toContain(
			"[keypad: caller pressed 5",
		);
		await expectStillLatestHeard(call);
		await reply(h, "Yes.");
		expect(h.scripted.requests).toHaveLength(3);
		expect(h.judge.requests).toHaveLength(0);
		await expectYesWentToModelAndNothingCommitted(call, []);
	});
});
