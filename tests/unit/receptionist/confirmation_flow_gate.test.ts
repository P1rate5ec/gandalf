// Wave 2 task 10, fix round 1 (security review, mutation M1): the `turn.awaitingAtStart` half
// of the reply gate. A heard, still-proposed action is NOT enough for a reply: the wait is
// consumed by the next turn, whatever it is, so a later "Yes." (answering something else) goes
// to the model and never commits a stale read-back. Each test first shows that `latestHeard`
// still returns the action, so only `awaitingAtStart` stands between the "Yes." and a commit.
//
// Task 11 (addition F, section G): a kept reply is now re-asked by code in the same turn, and a
// "Yes." that goes to the model is followed by the nothing-saved event. The property stays: a
// re-ask or repetition the transport did not report heard to the end of its content leaves
// nothing awaited, and a "Yes." then commits nothing. Section G also pins the `latestHeard` half
// (`awaitedAction`): an awaited action that is no longer the call's open, heard, newest one is
// not checked.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { pendingActions } from "../../../src/db/schema.js";
import { stablePayloadHash } from "../../../src/domain/confirmation/index.js";
import { EVENTS } from "../../../src/receptionist/lines.js";
import { latestHeard } from "../../../src/services/pending_actions.js";
import { expectPresent } from "../../support/narrow.js";
import {
	type AwaitedCall,
	awaitedCall,
	contactRows,
	expectAwaitedYesIsChecked,
	reply,
} from "./confirmation_flow_support.js";
import { actionRow, audits, report } from "./one_pending_support.js";
import {
	auditCount,
	NOTHING_SAVED,
	reask,
	tailOf,
	userTexts,
} from "./reask_support.js";
import {
	auditActions,
	collect,
	type Harness,
	played,
	said,
	turnIdOf,
} from "./support.js";

const TOOL = "save_caller_details";
const SILENCE_REPROMPT = "Sorry, I didn't catch that. What can I do for you?";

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

/**
 * The "Yes." reached the model as the caller's turn, the nothing-saved event follows it (task
 * 11), and nothing was decided by code.
 */
async function expectYesWentToModelAndNothingCommitted(
	call: AwaitedCall,
	checkedBefore: unknown[],
): Promise<void> {
	const harness = call.h;
	const users = userTexts(harness.scripted.requests.at(-1));
	expect(users).toContain("Yes.");
	expect(users.at(-1)).toBe(NOTHING_SAVED);
	expect(users.lastIndexOf("Yes.")).toBe(users.length - 2);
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
		// Ruling K: the first reply WAS checked and kept; the model answered it; code re-asked.
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			KEPT,
		]);
		expect(said(kept)[0]).toBe("Take your time.");
		expect(tailOf(kept, reask(call.content))).toBe(reask(call.content));
		// The transport reports the turn cut off inside the re-ask's content (its first
		// sentence only): the re-ask was not heard to the end, so nothing is awaited.
		const cut = said(kept).slice(0, 2).join(" ");
		expect(await report(h, turnIdOf(kept), cut, true)).toEqual({ ok: true });
		expect(await auditCount(h, "reply_awaited")).toBe(1); // the proposal's only
		await expectStillLatestHeard(call);
		const events = await reply(h, "Yes.");
		expect(said(events)[0]).toBe("Okay, noted.");
		expect(h.scripted.requests).toHaveLength(3);
		expect(h.judge.requests).toHaveLength(1);
		await expectYesWentToModelAndNothingCommitted(call, [KEPT]);
	});

	test("control: the same re-ask reported heard to the end makes the next yes commit", async () => {
		const call = await awaitedCall(
			[{ events: say("Take your time.") }, { events: say("Okay, noted.") }],
			{ judge: ["unclear"] },
		);
		h = call.h;
		await played(h, await reply(h, "Hmm, let me think."));
		expect(await auditCount(h, "reply_awaited")).toBe(2);
		await reply(h, "Yes.");
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			KEPT,
			{ tool_name: TOOL, verdict: "agreed", failed: false, via: "plain" },
		]);
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
	});

	test("a kept reply, a silence turn, then yes commits nothing", async () => {
		const call = await awaitedCall(
			[{ events: say("Take your time.") }, { events: say("Okay, noted.") }],
			{ judge: ["unclear"] },
		);
		h = call.h;
		// Task 11: the re-ask is heard to the end, so the action IS awaited before the silence.
		await played(h, await reply(h, "Hmm, let me think."));
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			KEPT,
		]);
		expect(await auditCount(h, "reply_awaited")).toBe(2);
		// The silence turn is answered by code (today's re-prompt line), not by the model, and
		// it repeats no read-back.
		const quiet = await collect(h.session.handleInput({ kind: "silence" }));
		expect(said(quiet)).toEqual([SILENCE_REPROMPT]);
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
		const keyed = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "5" }),
		);
		// Ruling K: the keypad path ran (its event reached the model) and kept the action;
		// task 13 J.8: the keypad event is followed by the nothing-saved event.
		const keyedUsers = userTexts(h.scripted.requests[1]);
		const keyAt = keyedUsers.findIndex((t) =>
			t.startsWith("[keypad: caller pressed 5"),
		);
		expect(keyAt).toBeGreaterThanOrEqual(0);
		expect(keyedUsers[keyAt + 1]).toBe(EVENTS.nothing_saved);
		// Ruling U.4: and it is the last thing the model is told before its turn.
		expect(keyedUsers.at(-1)).toBe(EVENTS.nothing_saved);
		// Task 11: the model-path turn ends with the read-back repeated by code; not reported.
		expect(tailOf(keyed, reask(call.content))).toBe(reask(call.content));
		await expectStillLatestHeard(call);
		await reply(h, "Yes.");
		expect(h.scripted.requests).toHaveLength(3);
		expect(h.judge.requests).toHaveLength(0);
		await expectYesWentToModelAndNothingCommitted(call, []);
	});
});

/** A "Yes." on an awaited action the gate must not take as its reply. */
async function expectYesNotChecked(call: AwaitedCall): Promise<void> {
	const harness = call.h;
	const requests = harness.scripted.requests.length;
	await reply(harness, "Yes.");
	expect(await auditActions(harness)).not.toContain("reply_checked");
	expect(harness.judge.requests).toHaveLength(0);
	expect(harness.scripted.requests).toHaveLength(requests + 1);
	expect(userTexts(harness.scripted.requests.at(-1))).toContain("Yes.");
	const actions = await auditActions(harness);
	expect(actions).not.toContain("action_confirmed");
	expect(actions).not.toContain("action_committed");
	expect(await contactRows(harness)).toEqual([]);
}

// Section G: the `latestHeard` half of the gate. Each call's action IS awaited when the reply
// arrives (`reply_awaited`); only `awaitedAction`'s status, heard, expiry and id conditions stand
// between the "Yes." and a commit. Ruling K's control: the same "Yes." on an untouched awaited
// read-back is checked and commits (`expectAwaitedYesIsChecked`).
describe("the awaited row must still be the call's open, heard, newest one (section G)", () => {
	async function awaited(): Promise<AwaitedCall> {
		const call = await awaitedCall([{ events: say("Okay.") }]);
		h = call.h;
		expect(await auditCount(h, "reply_awaited")).toBe(1);
		return call;
	}

	test("an awaited action that expired before the reply is not checked", async () => {
		const call = await awaited();
		const row = await actionRow(call.h, call.actionId);
		call.h.services.clock.set(row.expiresAt);
		await expectYesNotChecked(call);
		expect((await actionRow(call.h, call.actionId)).status).not.toBe(
			"confirmed",
		);
		await expectAwaitedYesIsChecked();
	});

	test("an awaited action closed before the reply is not checked", async () => {
		const call = await awaited();
		await call.h.db
			.update(pendingActions)
			.set({ status: "superseded", resolvedAt: call.h.services.clock.now() });
		await expectYesNotChecked(call);
		expect((await actionRow(call.h, call.actionId)).status).toBe("superseded");
		await expectAwaitedYesIsChecked();
	});

	test("an awaited action whose hearing was withdrawn is not checked", async () => {
		const call = await awaited();
		await call.h.db
			.update(pendingActions)
			.set({ readBackSpokenAt: null, readBackTurnId: null });
		await expectYesNotChecked(call);
		expect((await actionRow(call.h, call.actionId)).status).toBe("proposed");
		await expectAwaitedYesIsChecked();
	});

	test("an awaited action that is no longer the newest heard one is not checked", async () => {
		const call = await awaited();
		const old = await actionRow(call.h, call.actionId);
		call.h.services.clock.advance(1_000);
		const now = call.h.services.clock.now();
		const payload = { full_name: "Bo Testfake", phone_e164: "+14165550177" };
		await call.h.db.insert(pendingActions).values({
			id: "00000000-0000-4000-8000-0000000000b1",
			callId: call.h.session.callId,
			toolName: TOOL,
			payload,
			payloadHash: stablePayloadHash(payload),
			readBack: "I have your name as Bo Testfake.",
			status: "proposed",
			issuedAfterCallerSeq: old.issuedAfterCallerSeq,
			expiresAt: old.expiresAt,
			createdAt: now,
			readBackSpokenAt: now,
		});
		expect(
			expectPresent(await latestHeard(call.h.services, call.h.session.callId))
				.id,
		).not.toBe(call.actionId); // precondition
		await expectYesNotChecked(call);
		expect((await actionRow(call.h, call.actionId)).status).toBe("proposed");
	});
});
