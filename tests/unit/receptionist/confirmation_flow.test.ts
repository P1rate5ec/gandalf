// Wave 2 task 10 (K-03 rest, K-04, K-06): the caller's reply to the awaited, heard read-back
// goes through the reply check, and code commits, closes or keeps the action. The model has
// no confirm tool, so it has no path to a commit.
import { afterEach, describe, expect, test, vi } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { pendingActions, tasks } from "../../../src/db/schema.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { expectPresent } from "../../support/narrow.js";
import {
	awaitedCall,
	contactRows,
	coreOf,
	EVENT_TEXT,
	expectAwaitedYesIsChecked,
	FOLLOW_UP_TITLE,
	failingCommitRegistry,
	lastUserText,
	NOT_COMPLETED_LINE,
	PROBE,
	reply,
	SAVED_LINE,
	unclearCount,
} from "./confirmation_flow_support.js";
import { outcomeOf } from "./keypad_flow_support.js";
import { actionRow, audits, proposingCall } from "./one_pending_support.js";
import {
	actionsOf,
	assistantTexts,
	COLLECT_ONE_DIGIT,
	failurePrompt,
	keypad,
	REPLY_NOT_CHECKED,
	reask,
	sentenceCount,
	tailOf,
	userTexts,
} from "./reask_support.js";
import {
	auditActions,
	collect,
	confirmLatest,
	type Harness,
	openSession,
	played,
	said,
	toolMessageOf,
	tools,
} from "./support.js";

const TOOL = "save_caller_details";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** The JSON between the event's fixed prefix and suffix. */
function jsonInside(text: string, prefix: string, suffix: string): unknown {
	expect(text.startsWith(prefix), text).toBe(true);
	expect(text.endsWith(suffix), text).toBe(true);
	return JSON.parse(text.slice(prefix.length, text.length - suffix.length));
}

describe("the awaited reply decides the action (task 10)", () => {
	test("plain yes on the awaited read-back commits by voice and speaks the outcome", async () => {
		const call = await awaitedCall([{ events: say("Anything else?") }]);
		h = call.h;
		const events = await reply(h, "Yes.");
		expect(said(events)).toEqual([SAVED_LINE, "Anything else?"]);
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("confirmed");
		expect(row.result).toMatchObject({ status: "ok" });
		const [committed] = await audits(h, "action_committed");
		expect(committed?.data).toMatchObject({
			tool_name: TOOL,
			status: "ok",
			confirmed_by: "voice",
		});
		const [verified] = await contactRows(h);
		expect(verified?.fullName).toBe("Ana Lima");
		expect(expectPresent(verified).phoneVerifiedAt).not.toBeNull();
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL, verdict: "agreed", failed: false, via: "plain" },
		]);
		expect(h.judge.requests).toHaveLength(0);
		// The model gets the caller's words, then the outcome event; it has nothing to commit.
		const request = h.scripted.requests[1];
		expect(JSON.stringify(request?.messages)).toContain('"Yes."');
		const [prefix, suffix] = EVENT_TEXT.action_outcome(TOOL, "\u0000").split(
			"\u0000",
		) as [string, string];
		const result = jsonInside(lastUserText(request), prefix, suffix) as Record<
			string,
			unknown
		>;
		expect(result.status).toBe("ok");
		expect(
			Object.keys(result).every((k) => ["status", "code", "data"].includes(k)),
		).toBe(true);
	});

	test("a commit that does not go through gives the model the not-completed event", async () => {
		h = await openSession({
			registry: failingCommitRegistry(),
			steps: [
				tools({ id: "p1", name: PROBE, args: {} }),
				{ events: say("I can take a message for the team.") },
			],
		});
		await collect(h.session.greet());
		await played(
			h,
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: "Run the probe please.",
				}),
			),
		);
		const events = await reply(h, "Yes.");
		expect(said(events)).toEqual([
			NOT_COMPLETED_LINE,
			"I can take a message for the team.",
		]);
		const text = lastUserText(h.scripted.requests[1]);
		expect(text).toContain("did NOT go through");
		expect(JSON.stringify(h.scripted.requests[1]?.messages)).not.toContain(
			"was carried out",
		);
		const [prefix, suffix] = EVENT_TEXT.action_not_completed(
			PROBE,
			"\u0000",
		).split("\u0000") as [string, string];
		expect(jsonInside(text, prefix, suffix)).toMatchObject({
			status: "unavailable",
			code: "slot_taken",
		});
		const [row] = await h.db.select().from(pendingActions);
		expect(row?.status).toBe("failed");
		expect(row?.result).toMatchObject({
			status: "unavailable",
			code: "slot_taken",
		});
		// Task 6 (addition E): the owner's callback task that makes the spoken line true.
		const followUps = (await h.db.select().from(tasks)).filter(
			(t) => t.title === FOLLOW_UP_TITLE,
		);
		expect(followUps).toHaveLength(1);
	});

	test("the judge counts as a model call", async () => {
		const call = await awaitedCall([{ events: say("Anything else?") }], {
			judge: ["agreed"],
		});
		h = call.h;
		const core = coreOf(h);
		const before = core.modelCalls;
		await reply(h, "Sounds good.");
		expect(h.judge.requests).toHaveLength(1);
		expect(h.scripted.requests).toHaveLength(2);
		expect(core.modelCalls).toBe(before + 2);
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
	});

	test("plain no closes the action declined and the model is told", async () => {
		const call = await awaitedCall([{ events: say("What should I change?") }]);
		h = call.h;
		await reply(h, "No.");
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("declined");
		expect(row.result).toEqual({ closed_by: "caller", verdict: "declined" });
		expect((await audits(h, "action_declined")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL, by: "voice" },
		]);
		expect(lastUserText(h.scripted.requests[1])).toBe(
			EVENT_TEXT.declined_by_caller(TOOL),
		);
		expect(h.judge.requests).toHaveLength(0);
		// Nothing was stored for the contact.
		expect(await contactRows(h)).toEqual([]);
		const actions = await auditActions(h);
		expect(actions).not.toContain("action_confirmed");
		expect(actions).not.toContain("action_committed");
		expect(actions).not.toContain("contact_details_confirmed");
	});

	test("changed closes the action superseded", async () => {
		const call = await awaitedCall(
			[{ events: say("What is the right name?") }],
			{
				judge: ["changed"],
			},
		);
		h = call.h;
		await reply(h, "Not Lima, it's Silva.");
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("superseded");
		expect(row.result).toEqual({ closed_by: "caller", verdict: "changed" });
		expect((await audits(h, "action_superseded")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL, by: "voice" },
		]);
		expect(lastUserText(h.scripted.requests[1])).toBe(
			EVENT_TEXT.changed_by_caller(TOOL),
		);
		expect(await contactRows(h)).toEqual([]);
	});

	test("unclear keeps the action and the model answers", async () => {
		const call = await awaitedCall([{ events: say("Take your time.") }], {
			judge: ["unclear"],
		});
		h = call.h;
		const events = await reply(h, "Hmm, let me think.");
		// Task 11: the model's words, then the re-ask by code (the read-back itself).
		expect(said(events)[0]).toBe("Take your time.");
		expect(said(events)).toHaveLength(1 + sentenceCount(reask(call.content)));
		expect(tailOf(events, reask(call.content))).toBe(reask(call.content));
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL, verdict: "unclear", failed: false, via: "judge" },
		]);
		expect(lastUserText(h.scripted.requests[1])).toBe(
			EVENT_TEXT.unclear_reply(TOOL),
		);
		expect(unclearCount(coreOf(h), call.actionId)).toBe(1);
		expect(await contactRows(h)).toEqual([]);
	});

	// Task 11, review focus 1: a failed check never reaches the model as agreement, and the
	// caller is asked for 1 or 2 in the same turn, with no model round.
	test("a judge failure asks for the keypad at once, without a model round", async () => {
		const call = await awaitedCall([{ events: say("Thanks, saved.") }], {
			judge: [{ fail: true }],
		});
		h = call.h;
		const requests = h.scripted.requests.length;
		const events = await reply(h, "Hmm maybe.");
		expect(h.judge.requests).toHaveLength(1); // the check ran and the judge failed
		expect(h.scripted.requests).toHaveLength(requests);
		const prompt = failurePrompt(call.content);
		expect(said(events)).toHaveLength(sentenceCount(prompt));
		// k sentences of the keypad prompt, plus the fixed line before them.
		const k = sentenceCount(keypad(call.content));
		expect(
			said(events)
				.slice(-(k + 1))
				.join(" "),
		).toBe(prompt);
		expect(actionsOf(events)).toContainEqual(COLLECT_ONE_DIGIT);
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			{
				tool_name: TOOL,
				verdict: "unclear",
				failed: true,
				via: "judge_failed",
				failure_kind: "provider_error",
			},
		]);
		expect(await auditActions(h)).toContain("read_back_keypad_prompted");
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		expect(await contactRows(h)).toEqual([]);
		// A failure does not count toward the unclear replies.
		expect(unclearCount(coreOf(h), call.actionId) ?? 0).toBe(0);
		// The next model request (after keypad 1) holds the caller's words, the failure event
		// (never agreement) and the code's prompt as one assistant entry.
		await played(h, events); // heard to the end: the keypad prompt is awaited (task 12)
		const after = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		const next = h.scripted.requests.at(-1);
		const users = userTexts(next);
		expect(users).toContain("Hmm maybe.");
		expect(users).toContain(REPLY_NOT_CHECKED(TOOL));
		expect(users.indexOf(REPLY_NOT_CHECKED(TOOL))).toBeGreaterThan(
			users.indexOf("Hmm maybe."),
		);
		// Review focus 1: nothing up to the key told the model the caller agreed. Task 12: the
		// only agreement is keypad 1's own outcome event, the last user message, after the
		// failure event.
		const agreed = users.filter((t) => t.includes("the caller agreed"));
		expect(agreed).toEqual([users.at(-1)]);
		expect(outcomeOf(users.at(-1) ?? "").status).toBe("ok");
		expect(users.lastIndexOf(REPLY_NOT_CHECKED(TOOL))).toBeLessThan(
			users.length - 1,
		);
		expect(
			assistantTexts(next).filter(
				(t) => t === prompt || t === keypad(call.content),
			),
		).toHaveLength(1);
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		expect((await audits(h, "action_committed"))[0]?.data).toMatchObject({
			confirmed_by: "dtmf",
		});
		expect(said(after)[0]).toBe(SAVED_LINE);
	});

	test("a yes with nothing awaited goes to the model and commits nothing", async () => {
		// The read-back is never reported played: nothing is heard, so nothing is awaited.
		const call = await proposingCall([
			tools({ id: "s1", name: TOOL, args: { full_name: "Ana Lima" } }),
			{ events: say("Sorry, could you say that again?") },
		]);
		h = call.h;
		await reply(h, "Yes.");
		expect(h.scripted.requests).toHaveLength(2);
		expect(JSON.stringify(h.scripted.requests[1]?.messages)).toContain(
			'"Yes."',
		);
		expect(h.judge.requests).toHaveLength(0);
		const actions = await auditActions(h);
		for (const absent of [
			"reply_checked",
			"action_confirmed",
			"action_committed",
			"action_declined",
			"action_superseded",
			"action_refused",
		])
			expect(actions, absent).not.toContain(absent);
		// Every row, whatever its status, is still only proposed.
		const statuses = (await h.db.select().from(pendingActions)).map(
			(r) => r.status,
		);
		expect(statuses).toEqual(["proposed"]);
		expect(await contactRows(h)).toEqual([]);
		// Ruling K: the same "Yes." on a heard read-back is checked and commits.
		await expectAwaitedYesIsChecked();
	});

	test("the model cannot confirm: a model calling confirm_action gets unknown_tool", async () => {
		const registry = createPublicToolRegistry();
		const commits = vi.spyOn(registry, "confirmAndCommit");
		const call = await awaitedCall(
			[confirmLatest("c1"), { events: say("Take your time.") }],
			{ registry, judge: ["unclear"] },
		);
		h = call.h;
		await reply(h, "Hmm, let me think.");
		// Ruling K: the reply really went through the check (kept as unclear by the judge).
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL, verdict: "unclear", failed: false, via: "judge" },
		]);
		expect(
			JSON.parse(toolMessageOf(h.scripted.requests[2], "confirm_action")),
		).toEqual({ status: "refused", code: "unknown_tool" });
		expect(commits).not.toHaveBeenCalled();
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		const actions = await auditActions(h);
		expect(actions).not.toContain("action_confirmed");
		expect(actions).not.toContain("action_committed");
		expect((await audits(h, "tool_unknown")).map((a) => a.data)).toEqual([
			{ attempted_name_length: "confirm_action".length, scope: "public" },
		]);
		expect(h.scripted.requests.length).toBeGreaterThan(0);
		for (const request of h.scripted.requests)
			expect(request.tools.map((t) => t.name)).not.toContain("confirm_action");
		expect(await contactRows(h)).toEqual([]);
	});

	test("a reply with an emergency phrase takes the emergency path first", async () => {
		const call = await awaitedCall([], { judge: [] });
		h = call.h;
		await reply(h, "Yes, but I smell gas in the basement.");
		const actions = await auditActions(h);
		expect(actions).toContain("emergency_triggered");
		expect(actions).not.toContain("reply_checked");
		expect(actions).not.toContain("action_committed");
		expect(h.judge.requests).toHaveLength(0);
		expect(h.scripted.requests).toHaveLength(1);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		// Ruling K: without the emergency phrase, a "Yes." on the same heard read-back is checked.
		await expectAwaitedYesIsChecked();
	});
});
