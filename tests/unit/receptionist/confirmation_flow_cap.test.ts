// Wave 2 task 11 (R2-W2-E1, round-3 note 2, ruling H): at the per-call model-call cap the judge
// is not called; the reply goes to the keypad without a model round, and the keypad prompt is
// spoken at most once. The next input is keypad 1 or 2, or (ruling H) a plain spoken "yes" or "no"
// to the prompt reported heard to the end of its content, honoured by the normal reply flow;
// anything else closes the call politely (limit_close, the callback task) and the pending details
// are settled at call end (stored unverified with the review task). So the cap never loops.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { tasks } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { expectPresent } from "../../support/narrow.js";
import {
	awaitedCall,
	contactRows,
	reply,
	SAVED_LINE,
} from "./confirmation_flow_support.js";
import {
	actionRow,
	audits,
	CA,
	NAME_SENTENCE,
	report,
} from "./one_pending_support.js";
import {
	actionsOf,
	auditCount,
	COLLECT_ONE_DIGIT,
	failurePrompt,
	KEYPAD_WORDS,
	keypad,
	sentenceCount,
	TOOL,
} from "./reask_support.js";
import {
	actions,
	auditActions,
	collect,
	type Harness,
	played,
	said,
	turnIdOf,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const CALLBACK_TITLE = "Callback: call closed (limit reached)";

/** limits.max_model_calls_per_call 1: the proposal used the one call; the read-back is heard. */
async function atTheCap() {
	const call = await awaitedCall([], {
		config: { ...CA, limits: { max_model_calls_per_call: 1 } },
		judge: ["agreed"],
	});
	h = call.h;
	expect(h.scripted.requests).toHaveLength(1); // precondition: the cap is used up
	const events = await reply(h, "Sounds good.");
	return { call, events };
}

/** The call was closed politely for the model-call cap; the keypad prompt was spoken once. */
async function expectPoliteClose(events2: Awaited<ReturnType<typeof collect>>) {
	if (h === undefined) throw new Error("no harness");
	expect(said(events2).at(-1)).toBe(LINES.limit_close);
	expect(actions(events2)).toContain("hangup");
	const [limit] = await audits(h, "limit_reached");
	expect(limit?.data).toMatchObject({ limit: "model_calls" });
	expect(said(events2).join(" ")).not.toContain(KEYPAD_WORDS);
	// Spoken at most once: one keypad prompt in the whole call.
	expect(
		(await audits(h, "read_back_keypad_prompted")).map((a) => a.data),
	).toEqual([{ tool_name: TOOL }]);
	expect(h.judge.requests).toHaveLength(0);
	expect(h.scripted.requests).toHaveLength(1); // no model request after the cap
}

/** The call was closed politely for the model-call cap, and nothing was committed. */
async function expectClosedForCap(
	events2: Awaited<ReturnType<typeof collect>>,
) {
	if (h === undefined) throw new Error("no harness");
	await expectPoliteClose(events2);
	expect(await auditActions(h)).not.toContain("action_committed");
}

/** After the call ends: the callback task, and the details stored unverified with the review task. */
async function expectFollowedUp(): Promise<void> {
	if (h === undefined) throw new Error("no harness");
	await h.session.end("caller_hangup");
	const all = await h.db.select().from(tasks);
	expect(
		all.filter((t) => t.kind === "callback" && t.title === CALLBACK_TITLE),
	).toHaveLength(1);
	expect(all.filter((t) => t.kind === "review_unverified")).toHaveLength(1);
	const [contact] = await contactRows(h);
	expect(contact?.fullName).toBe("Ana Lima");
	expect(contact?.phoneVerifiedAt).toBeNull();
}

describe("the model-call cap during a reply (task 11)", () => {
	test("at the model-call cap the judge is not called and the reply goes to the keypad", async () => {
		const { call, events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		expect(h.judge.requests).toHaveLength(0);
		expect(h.scripted.requests).toHaveLength(1); // no model round either
		const [checked] = await audits(h, "reply_checked");
		expect(checked).toMatchObject({
			data: { failed: true, via: "cap_reached" },
		});
		const k = sentenceCount(keypad(call.content));
		expect(
			said(events)
				.slice(-(k + 1))
				.join(" "),
		).toBe(failurePrompt(call.content));
		expect(actionsOf(events)).toContainEqual(COLLECT_ONE_DIGIT);
		expect(actions(events)).not.toContain("hangup");
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
	});

	test("at the cap the keypad prompt is spoken once; a non-decisive next input closes the call politely", async () => {
		const { events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		const events2 = await reply(h, "Hmm, what was that?");
		await expectClosedForCap(events2);
		expect(h.judge.requests).toHaveLength(0);
		await expectFollowedUp();
	});

	test("at the cap, other digits after the keypad prompt also close the call", async () => {
		const { events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		const events2 = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "5" }),
		);
		await expectClosedForCap(events2);
		await expectFollowedUp();
	});

	// Addition C: the caller's way forward at the cap is the keypad. Keypad 1 commits; the
	// model is then out of calls, so the call closes politely after the commit.
	test("at the cap, keypad 1 after the keypad prompt commits", async () => {
		const { call, events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		const events2 = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		expect((await audits(h, "action_committed"))[0]?.data).toMatchObject({
			confirmed_by: "dtmf",
		});
		expect(said(events2).join(" ")).not.toContain(KEYPAD_WORDS);
		const [contact] = await contactRows(h);
		expect(expectPresent(contact).phoneVerifiedAt).not.toBeNull();
	});

	// Ruling H: a plain spoken answer to the cap's keypad prompt, heard to the end of its
	// content, is honoured by the normal reply flow (no model call), then the call closes
	// politely for the limit, as after keypad 1.
	test("at the cap, a plain yes to the heard keypad prompt commits by voice, then the call closes politely", async () => {
		const { call, events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		expect(await auditCount(h, "reply_awaited")).toBe(2); // heard to the end
		const events2 = await reply(h, "Yes.");
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("confirmed");
		const committed = await audits(h, "action_committed");
		expect(committed).toHaveLength(1);
		expect(committed[0]?.data).toMatchObject({ confirmed_by: "voice" });
		expect((await audits(h, "reply_checked")).at(-1)?.data).toEqual({
			tool_name: TOOL,
			verdict: "agreed",
			failed: false,
			via: "plain",
		});
		// The outcome is spoken by code, then the polite close.
		expect(said(events2)).toContain(SAVED_LINE);
		expect(said(events2).indexOf(SAVED_LINE)).toBeLessThan(
			said(events2).length - 1,
		);
		await expectPoliteClose(events2);
		const [contact] = await contactRows(h);
		expect(expectPresent(contact).phoneVerifiedAt).not.toBeNull();
		await h.session.end("caller_hangup");
		expect(
			(await h.db.select().from(tasks)).filter(
				(t) => t.kind === "callback" && t.title === CALLBACK_TITLE,
			),
		).toHaveLength(1);
	});

	test("at the cap, a plain no to the heard keypad prompt closes the action, then the call closes politely", async () => {
		const { call, events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		const events2 = await reply(h, "No.");
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("declined");
		expect(row.result).toEqual({ closed_by: "caller", verdict: "declined" });
		await expectClosedForCap(events2);
		await h.session.end("caller_hangup");
		expect(await contactRows(h)).toEqual([]); // rejected details are never stored
	});

	test("at the cap, a plain yes when the keypad prompt was cut inside the read-back is not honoured", async () => {
		const { call, events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		// Cut after "Sorry, I didn't catch that." and the first read-back sentence.
		const cut = said(events).slice(0, 2).join(" ");
		expect(cut).toContain(NAME_SENTENCE);
		expect(await report(h, turnIdOf(events), cut, true)).toEqual({ ok: true });
		expect(await auditCount(h, "reply_awaited")).toBe(1); // the proposal's only
		const events2 = await reply(h, "Yes.");
		await expectClosedForCap(events2);
		expect(await audits(h, "reply_checked")).toHaveLength(1);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		await expectFollowedUp();
	});

	test("at the cap, a reply that is not plain closes the call: the judge is not called", async () => {
		const { events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		const events2 = await reply(h, "Sounds good.");
		await expectClosedForCap(events2);
		expect(await audits(h, "reply_checked")).toHaveLength(1);
		await expectFollowedUp();
	});

	test("at the cap, a low-confidence plain yes commits nothing and the call closes politely", async () => {
		const { call, events } = await atTheCap();
		if (h === undefined) throw new Error("no harness");
		await played(h, events);
		const events2 = await reply(h, "Yes.", 0.3);
		await expectClosedForCap(events2);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		await expectFollowedUp();
	});
});

// Ruling J: after the keypad prompt each further unclear reply gets the keypad prompt again,
// bounded by the per-call limits. With a small model-call cap the repetition ends in the polite
// close with a callback task, never in a loop.
describe("repeated unclear replies are bounded by the model-call cap (ruling J)", () => {
	test("repeated unclear replies end in the polite close with a callback task", async () => {
		const call = await awaitedCall(
			[
				{ events: say("Take your time.") },
				{ events: say("No rush.") },
				{ events: say("Sure.") },
			],
			{
				config: { ...CA, limits: { max_model_calls_per_call: 7 } },
				judge: ["unclear", "unclear", "unclear"],
			},
		);
		h = call.h;
		let closedAt = -1;
		for (let i = 0; i < 10; i++) {
			const events = await reply(h, "Hmm, not sure.");
			if (actions(events).includes("hangup")) {
				closedAt = i;
				expect(said(events).at(-1)).toBe(LINES.limit_close);
				break;
			}
			await played(h, events);
		}
		// Re-ask, keypad, keypad, the cap's keypad prompt, then the close: five replies.
		expect(closedAt).toBe(4);
		expect(await auditCount(h, "read_back_reasked")).toBe(1);
		expect(await auditCount(h, "read_back_keypad_prompted")).toBe(3);
		expect((await audits(h, "limit_reached"))[0]?.data).toMatchObject({
			limit: "model_calls",
		});
		expect(await auditActions(h)).not.toContain("action_committed");
		await h.session.end("caller_hangup");
		expect(
			(await h.db.select().from(tasks)).filter(
				(t) => t.kind === "callback" && t.title === CALLBACK_TITLE,
			),
		).toHaveLength(1);
	});
});
