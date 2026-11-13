// Wave 2 task 13, coordinator's additions J.2, J.3, J.4 and J.8 (from the task 11 and task 12
// reviews), on the real session. Time is a ManualClock moved at a named point (inside the judge,
// or when the reply check is audited), never by wall-clock margins. TTL 180 s, set explicitly.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import {
	failedJudgement,
	type ReplyJudge,
} from "../../../src/adapters/reply_judge/port.js";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	awaitedCall,
	contactRows,
	coreOf,
	reply,
} from "./confirmation_flow_support.js";
import { expectKeyThenNothingSaved, press } from "./keypad_flow_support.js";
import {
	actionRow,
	audits,
	CA,
	proposingCall,
	saveDetails,
} from "./one_pending_support.js";
import {
	actionsOf,
	auditCount,
	entityAudits,
	KEYPAD_WORDS,
	NOTHING_SAVED,
	PROPOSED_BODY,
	READ_BACK_LAPSED,
	REJECTED_TITLE,
	REPLY_NOT_CHECKED,
	REVIEW_TITLE,
	TOOL,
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
	said,
} from "./support.js";

const TTL_SECONDS = 180;
const LAPSE_MS = 200_000;
const TTL = { ...CA, limits: { pending_action_ttl_seconds: TTL_SECONDS } };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** A judge that lets the read-back lapse while it runs, then answers `answer`. */
function lapsingJudge(answer: "failed" | "agreed") {
	const state: { advance?: (ms: number) => void } = {};
	const judge: ReplyJudge = {
		async judge() {
			state.advance?.(LAPSE_MS);
			return answer === "failed"
				? failedJudgement("provider_error")
				: { verdict: "agreed", failed: false };
		},
	};
	return { judge, state };
}

/**
 * Ruling K: the lapsed details action is closed and the review task raised at once, and NO value
 * is stored mid-call (no contact row, no store audit, no `stored_unverified` mark).
 */
async function expectClosedNotStored(harness: Harness, actionId: string) {
	const row = await actionRow(harness, actionId);
	expect(row.status).toBe("expired");
	expect(row.result ?? {}).not.toHaveProperty("stored_unverified");
	expect(await contactRows(harness)).toEqual([]);
	expect(await auditActions(harness)).not.toContain(
		"contact_details_saved_unverified",
	);
	expect(await reviewTasks(harness)).toEqual([
		[REVIEW_TITLE, UNCONFIRMED_BODY],
	]);
	expect(await auditActions(harness)).not.toContain("action_committed");
}

/** The call's review_unverified tasks as [title, body] (other tasks, such as a cap's callback, aside). */
async function reviewTasks(harness: Harness) {
	return (await tasksOf(harness))
		.filter((t) => t.kind === "review_unverified")
		.map((t) => [t.title, t.body]);
}

/** At call end the details are stored unverified once, and the one task says so. */
async function expectStoredAtEnd(harness: Harness) {
	expect(await auditCount(harness, "contact_details_saved_unverified")).toBe(1);
	const contacts = await contactRows(harness);
	expect(contacts.map((c) => [c.fullName, c.phoneVerifiedAt])).toEqual([
		["Ana Lima", null],
	]);
	// Stored as a system expiry, never as rejected: one review task, the stored wording.
	expect(await reviewTasks(harness)).toEqual([[REVIEW_TITLE, PROPOSED_BODY]]);
}

/** How many user messages of the request are exactly `text`. */
function count(texts: string[], text: string): number {
	return texts.filter((t) => t === text).length;
}

describe("J.2: the keypad prompt cannot be spoken because the read-back lapsed meanwhile", () => {
	test("judge failed: the lapsed action is closed with the task (nothing stored), the model is told and answers in the same turn", async () => {
		const { judge, state } = lapsingJudge("failed");
		const call = await awaitedCall(
			[{ events: say("Let me take a message.") }, { events: say("Sure.") }],
			{ config: TTL, reply_judge: judge },
		);
		h = call.h;
		state.advance = (ms) => h?.services.clock.advance(ms);
		const events = await reply(h, "Probably");
		// The failure path ran: the reply check failed.
		expect((await audits(h, "reply_checked"))[0]?.data).toMatchObject({
			failed: true,
			via: "judge_failed",
		});
		// No keypad prompt was spoken, so none is recorded or claimed.
		expect(said(events).join(" ")).not.toContain(KEYPAD_WORDS);
		expect(actions(events)).not.toContain("collect_dtmf");
		expect(await auditActions(h)).not.toContain("read_back_keypad_prompted");
		expect(coreOf(h).capKeypadPromptFor).toBeUndefined();
		// Closed as noteLapsed does (ruling K: task now, values at the end); the model is told of the lapse, not of a keypad prompt.
		expect((await audits(h, "action_lapsed")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL },
		]);
		await expectClosedNotStored(h, call.actionId);
		expect(h.scripted.requests).toHaveLength(2);
		const users = userTexts(h.scripted.requests[1]);
		expect(users).toContain(READ_BACK_LAPSED(TOOL));
		expect(users).not.toContain(REPLY_NOT_CHECKED(TOOL));
		// The caller gets the model's answer in that same turn.
		expect(said(events)).toContain("Let me take a message.");
		// Told once: the next input does not repeat the lapse event.
		await reply(h, "Hello?");
		expect(
			count(userTexts(h.scripted.requests[2]), READ_BACK_LAPSED(TOOL)),
		).toBe(1);
		expect(await contactRows(h)).toEqual([]); // nothing stored before the end
		await h.session.end("caller_hangup");
		await expectStoredAtEnd(h);
	});

	test("at the model-call cap: the lapsed action is closed with the task (nothing stored) and the call closes politely, with no keypad wait", async () => {
		const call = await awaitedCall([], {
			config: {
				...CA,
				limits: {
					max_model_calls_per_call: 1,
					pending_action_ttl_seconds: TTL_SECONDS,
				},
			},
			judge: ["agreed"],
		});
		h = call.h;
		const harness = h;
		// The read-back lapses while the cap's failed check is recorded (before any prompt).
		const core = coreOf(harness);
		const audit = core.audit.bind(core);
		core.audit = async (action, data) => {
			if (action === "reply_checked") harness.services.clock.advance(LAPSE_MS);
			return audit(action, data);
		};
		const events = await reply(harness, "Sounds good.");
		expect((await audits(harness, "reply_checked"))[0]?.data).toMatchObject({
			failed: true,
			via: "cap_reached",
		});
		expect(said(events).join(" ")).not.toContain(KEYPAD_WORDS);
		expect(actionsOf(events).map((a) => a.kind)).not.toContain("collect_dtmf");
		expect(await auditActions(harness)).not.toContain(
			"read_back_keypad_prompted",
		);
		expect(core.capKeypadPromptFor).toBeUndefined();
		await expectClosedNotStored(harness, call.actionId);
		// At the cap the model turn is the polite close, in this same turn.
		expect(said(events).at(-1)).toBe(LINES.limit_close);
		expect(actions(events)).toContain("hangup");
		expect((await audits(harness, "limit_reached"))[0]?.data).toMatchObject({
			limit: "model_calls",
		});
		expect(harness.judge.requests).toHaveLength(0);
		// The call end (after the polite close) stores the details unverified, once.
		await harness.session.end("caller_hangup");
		await expectStoredAtEnd(harness);
	});
});

// Ruling L: action_commit.ts is unchanged; the refused row stays `expired` with result null. What
// matters: the mid-call rule (K) is applied at once, the model is told once, and the end-path
// settle treats the row as a system expiry (stored unverified once, not as rejected).
describe("J.3: a commit refused `expired` applies the mid-call rule at once (ruling L)", () => {
	test("the task is raised at once with nothing stored, the model is told once, and the call end stores once", async () => {
		const { judge, state } = lapsingJudge("agreed");
		const call = await awaitedCall(
			[{ events: say("Let me check.") }, { events: say("Okay.") }],
			{ config: TTL, reply_judge: judge },
		);
		h = call.h;
		state.advance = (ms) => h?.services.clock.advance(ms);
		await reply(h, "Sounds good.");
		// The commit was attempted and refused as expired (the path ran).
		expect((await audits(h, "action_refused")).map((a) => a.data)).toEqual([
			{ code: "expired", source: "reply_check" },
		]);
		// Ruling L: the refusal's own write stands (expired, result null).
		const refused = await actionRow(h, call.actionId);
		expect([refused.status, refused.result]).toEqual(["expired", null]);
		await expectClosedNotStored(h, call.actionId);
		expect(
			count(userTexts(h.scripted.requests[1]), READ_BACK_LAPSED(TOOL)),
		).toBe(1);
		await reply(h, "Hello?");
		expect(
			count(userTexts(h.scripted.requests[2]), READ_BACK_LAPSED(TOOL)),
		).toBe(1);
		expect(await contactRows(h)).toEqual([]);
		await h.session.end("caller_hangup");
		await expectStoredAtEnd(h);
		expect((await tasksOf(h)).map((t) => t.title)).not.toContain(
			REJECTED_TITLE,
		);
	});
});

describe("J.4: the closing audits carry the action as their entity", () => {
	test("action_lapsed", async () => {
		const call = await awaitedCall([{ events: say("Let me check.") }], {
			config: TTL,
		});
		h = call.h;
		h.services.clock.advance(LAPSE_MS);
		await reply(h, "Yes.");
		expect(await entityAudits(h, "action_lapsed")).toEqual([
			{
				entity_type: "pending_action",
				entity_id: call.actionId,
				data: { tool_name: TOOL },
			},
		]);
	});

	test("read_back_never_heard", async () => {
		const call = await proposingCall([
			saveDetails(),
			{ events: say("One moment.") },
			{ events: say("One moment.") },
			{ events: say("Okay.") },
		]);
		h = call.h;
		for (let i = 0; i < 3; i++) await reply(h, "Yes.");
		expect(await entityAudits(h, "read_back_never_heard")).toEqual([
			{
				entity_type: "pending_action",
				entity_id: call.actionId,
				data: { tool_name: TOOL },
			},
		]);
	});

	test("action_expired_at_call_end", async () => {
		const call = await proposingCall([saveDetails()]);
		h = call.h;
		await h.session.end("caller_hangup");
		expect(await entityAudits(h, "action_expired_at_call_end")).toEqual([
			{
				entity_type: "pending_action",
				entity_id: call.actionId,
				data: { tool_name: TOOL, heard: false },
			},
		]);
	});
});

describe("J.8: a keypad input that reaches the model while an action is pending", () => {
	test("pending but not awaited: any digits are followed by the nothing-saved event", async () => {
		const call = await proposingCall([
			saveDetails(),
			{ events: say("Please say yes or no.") },
		]);
		h = call.h;
		await press(h, "5");
		expect(h.scripted.requests).toHaveLength(2); // the key reached the model
		expectKeyThenNothingSaved(h.scripted.requests[1], "5");
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
	});

	test("awaited and heard: a digit other than 1 or 2 is followed by the nothing-saved event", async () => {
		const call = await awaitedCall([{ events: say("Please press 1 or 2.") }]);
		h = call.h;
		await press(h, "5");
		expect(h.scripted.requests).toHaveLength(2);
		expectKeyThenNothingSaved(h.scripted.requests[1], "5");
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		expect(await auditActions(h)).not.toContain("action_committed");
	});

	test("control: with nothing pending, a digit gets no nothing-saved event", async () => {
		h = await openSession({ steps: [{ events: say("How can I help?") }] });
		await collect(h.session.greet());
		await press(h, "5");
		expect(h.scripted.requests).toHaveLength(1);
		const users = userTexts(h.scripted.requests[0]);
		expect(users).not.toContain(NOTHING_SAVED);
		// The keypad event is the last thing the model is told: no event of any wording follows it.
		expect(users.at(-1)).toMatch(/^\[keypad: caller pressed 5/);
	});
});
