// Wave 2 task 11 (R2-W2-C2): each code prompt refreshes the read-back's expiry, and a read-back
// that lapses during the call is closed (`expired`, by the system), audited `action_lapsed` and
// told to the model before any model request; it is then neither checked nor repeated. Time is
// a ManualClock: no wall-clock margins. TTL 180 s (the default, set explicitly).
import { afterEach, describe, expect, test } from "vitest";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { closeAction } from "../../../src/services/action_close.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import {
	awaitedCall,
	contactRows,
	reply,
} from "./confirmation_flow_support.js";
import {
	actionRow,
	audits,
	CA,
	NAME_SENTENCE,
	proposingCall,
	saveDetails,
} from "./one_pending_support.js";
import {
	PROPOSED_BODY,
	READ_BACK_LAPSED,
	REVIEW_TITLE,
	reask,
	TOOL,
	tasksOf,
	UNCONFIRMED_BODY,
	userTexts,
} from "./reask_support.js";
import {
	auditActions,
	collect,
	type Harness,
	played,
	said,
} from "./support.js";

const TTL = { ...CA, limits: { pending_action_ttl_seconds: 180 } };
const SECOND = 1_000;

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

type RefreshExpiry = (
	deps: ServiceDeps,
	call_id: string,
	action_id: string,
) => Promise<boolean>;

/** Loaded per test, so a missing export fails each test by name. */
async function loadRefreshExpiry(): Promise<RefreshExpiry> {
	const module = (await import(
		"../../../src/services/pending_actions.js"
	)) as unknown as { refreshExpiry?: RefreshExpiry };
	if (typeof module.refreshExpiry !== "function")
		throw new Error("refreshExpiry is not exported from pending_actions.ts");
	return module.refreshExpiry;
}

/** closeAction as widened in task 11 (status "expired", by "system"). */
const closeWide = closeAction as unknown as (
	deps: ServiceDeps,
	input: { call_id: string; action_id: string; status: string; by: string },
) => Promise<boolean>;

describe("the expiry is refreshed by every code prompt (task 11)", () => {
	test("each code prompt refreshes the expiry", async () => {
		const call = await awaitedCall(
			[{ events: say("Take your time.") }, { events: say("Anything else?") }],
			{ config: TTL, judge: ["unclear"] },
		);
		h = call.h;
		const proposed = await actionRow(h, call.actionId);
		h.services.clock.advance(120 * SECOND);
		const events = await reply(h, "What happens next?");
		expect(said(events).join(" ").endsWith(reask(call.content))).toBe(true);
		// The re-ask moved the expiry to 180 s after it was said.
		const refreshed = await actionRow(h, call.actionId);
		expect(refreshed.expiresAt.getTime()).toBe(
			h.services.clock.now().getTime() + 180 * SECOND,
		);
		expect(refreshed.expiresAt.getTime()).toBeGreaterThan(
			proposed.expiresAt.getTime(),
		);
		await played(h, events);
		h.services.clock.advance(120 * SECOND); // 240 s after the proposal
		await reply(h, "Yes.");
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		expect(await auditActions(h)).not.toContain("action_lapsed");
	});

	test("refreshExpiry extends an open action and refuses a lapsed, resolved or other call's one", async () => {
		const refreshExpiry = await loadRefreshExpiry();
		const call = await proposingCall([saveDetails()], { config: TTL });
		h = call.h;
		const callId = h.session.callId;
		h.services.clock.advance(60 * SECOND);
		expect(await refreshExpiry(h.services, callId, call.actionId)).toBe(true);
		const row = await actionRow(h, call.actionId);
		expect(row.expiresAt.getTime()).toBe(
			h.services.clock.now().getTime() + 180 * SECOND,
		);
		expect(
			await refreshExpiry(
				h.services,
				"00000000-0000-4000-8000-0000000000ff",
				call.actionId,
			),
		).toBe(false);
		h.services.clock.set(row.expiresAt); // expiresAt <= now: lapsed
		expect(await refreshExpiry(h.services, callId, call.actionId)).toBe(false);
		expect((await actionRow(h, call.actionId)).expiresAt).toEqual(
			row.expiresAt,
		);
	});
});

describe("a read-back that lapses during the call (task 11)", () => {
	test("an action that lapses during the call tells the model and is not repeated", async () => {
		const call = await awaitedCall([{ events: say("Let me check.") }], {
			config: TTL,
			judge: [],
		});
		h = call.h;
		h.services.clock.advance(200 * SECOND);
		const events = await reply(h, "Yes.");
		expect((await actionRow(h, call.actionId)).status).toBe("expired");
		expect((await actionRow(h, call.actionId)).result).toEqual({
			closed_by: "system",
			verdict: "expired",
		});
		expect((await audits(h, "action_lapsed")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL },
		]);
		const actions = await auditActions(h);
		expect(actions).not.toContain("reply_checked");
		expect(h.judge.requests).toHaveLength(0);
		// The reply went to the model (the path ran), told of the lapse before the request.
		expect(h.scripted.requests).toHaveLength(2);
		const nextRequestText = JSON.stringify(h.scripted.requests[1]?.messages);
		expect(nextRequestText).toContain("read-back lapsed; nothing was saved");
		expect(userTexts(h.scripted.requests[1])).toContain(READ_BACK_LAPSED(TOOL));
		expect(userTexts(h.scripted.requests[1])).toContain("Yes.");
		expect(actions).not.toContain("read_back_repeated");
		expect(said(events)).toEqual(["Let me check."]);
		expect(actions).not.toContain("action_committed");
		expect(await contactRows(h)).toEqual([]);
	});

	test("a lapse noticed on a keypad input closes it too: keypad 1 commits nothing", async () => {
		const call = await awaitedCall([{ events: say("Let me check.") }], {
			config: TTL,
		});
		h = call.h;
		h.services.clock.advance(200 * SECOND);
		await collect(h.session.handleInput({ kind: "dtmf", digits: "1" }));
		expect((await actionRow(h, call.actionId)).status).toBe("expired");
		expect(await auditActions(h)).toContain("action_lapsed");
		expect(userTexts(h.scripted.requests[1])).toContain(READ_BACK_LAPSED(TOOL));
		expect(await auditActions(h)).not.toContain("action_committed");
	});

	// Round-3 note 3: a code prompt whose action lapsed during the model round is skipped; the
	// next input's noteLapsed tells the model.
	test("a read-back that lapses during the model round is not prompted; the next input tells the model", async () => {
		let harness: Harness | undefined;
		const lapseDuringRound: ScriptedStep = {
			respond: () => {
				harness?.services.clock.advance(200 * SECOND);
				return say("Let me check.");
			},
		};
		const call = await awaitedCall(
			[lapseDuringRound, { events: say("Hello again.") }],
			{ config: TTL, judge: ["unclear"] },
		);
		h = call.h;
		harness = h;
		const events = await reply(h, "What happens next?");
		expect(await audits(h, "reply_checked")).toHaveLength(1); // the keep path ran
		expect(said(events)).toEqual(["Let me check."]);
		expect(said(events).join(" ")).not.toContain(NAME_SENTENCE);
		const actions = await auditActions(h);
		expect(actions).not.toContain("read_back_reasked");
		expect(actions).not.toContain("read_back_keypad_prompted");
		await played(h, events);
		await reply(h, "Hello?");
		expect((await actionRow(h, call.actionId)).status).toBe("expired");
		expect(userTexts(h.scripted.requests[2])).toContain(READ_BACK_LAPSED(TOOL));
	});
});

// Task 13, ruling K (replaces round-3 note 6): a lapsed details action raises the review task at
// once and stores NO value; the call end stores the details unverified, once.
describe("a lapsed details action: task at once, values stored only at call end (task 13, ruling K)", () => {
	test("a lapsed details action raises the task at the lapse; the values are stored only at call end", async () => {
		const call = await awaitedCall(
			[{ events: say("Let me check.") }, { events: say("Okay.") }],
			{ config: TTL, judge: [] },
		);
		h = call.h;
		h.services.clock.advance(200 * SECOND);
		await reply(h, "Yes.");
		// The lapse path ran (task 11) ...
		expect((await actionRow(h, call.actionId)).status).toBe("expired");
		expect(await auditActions(h)).toContain("action_lapsed");
		// ... the owner has the task at once, and nothing is stored mid-call.
		expect((await actionRow(h, call.actionId)).result).toEqual({
			closed_by: "system",
			verdict: "expired",
		});
		expect(await contactRows(h)).toEqual([]);
		expect(await auditActions(h)).not.toContain(
			"contact_details_saved_unverified",
		);
		expect(await tasksOf(h)).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: REVIEW_TITLE,
				body: UNCONFIRMED_BODY,
			}),
		]);
		expect(await auditActions(h)).not.toContain("action_committed");
		await reply(h, "Hello?");
		expect(await contactRows(h)).toEqual([]); // still nothing before the end
		// The call end stores the details unverified once; the one task now says so.
		await h.session.end("caller_hangup");
		const contacts = await contactRows(h);
		expect(contacts.map((c) => [c.fullName, c.phoneVerifiedAt])).toEqual([
			["Ana Lima", null],
		]);
		expect(
			(await auditActions(h)).filter(
				(a) => a === "contact_details_saved_unverified",
			),
		).toHaveLength(1);
		expect((await actionRow(h, call.actionId)).result).toEqual({
			closed_by: "system",
			verdict: "expired",
			stored_unverified: true,
		});
		expect(await tasksOf(h)).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: REVIEW_TITLE,
				body: PROPOSED_BODY,
			}),
		]);
	});
});

describe("closeAction's system expiry (round-3 note 7)", () => {
	test("closeAction closes with a system expiry: result closed_by system, verdict expired, no audit of its own", async () => {
		const call = await proposingCall([saveDetails()], { config: TTL });
		h = call.h;
		const before = (await auditActions(h)).length;
		expect(
			await closeWide(h.services, {
				call_id: h.session.callId,
				action_id: call.actionId,
				status: "expired",
				by: "system",
			}),
		).toBe(true);
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("expired");
		expect(row.result).toEqual({ closed_by: "system", verdict: "expired" });
		expect(row.resolvedAt).not.toBeNull();
		expect((await auditActions(h)).length).toBe(before);
		// A second close finds nothing open.
		expect(
			await closeWide(h.services, {
				call_id: h.session.callId,
				action_id: call.actionId,
				status: "expired",
				by: "system",
			}),
		).toBe(false);
	});
});
