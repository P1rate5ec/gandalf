// Wave 2 task 13, fix round 1, ruling Q (b, c) mid-call: the system close of `noteLapsed` and
// `noteNeverHeard` and the task it raises are one unit. Raising the task is made to fail once by
// a database trigger (tests/integration/services/fail_once_support.ts). Afterwards the row is
// still `proposed`, the model was not told it lapsed (or was never heard), and no task or value
// exists; the call's end then closes and settles it exactly once, so no state "closed by the
// system, unsettled" is reachable. Time is a ManualClock moved by the test.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { failNextTaskWrite } from "../../integration/services/fail_once_support.js";
import {
	awaitedCall,
	contactRows,
	coreOf,
	reply,
} from "./confirmation_flow_support.js";
import {
	actionRow,
	CA,
	proposingCall,
	saveDetails,
} from "./one_pending_support.js";
import {
	auditCount,
	PROPOSED_BODY,
	READ_BACK_LAPSED,
	READ_BACK_NEVER_HEARD,
	REVIEW_TITLE,
	TOOL,
	tasksOf,
} from "./reask_support.js";
import type { Harness } from "./support.js";

const TTL = { ...CA, limits: { pending_action_ttl_seconds: 180 } };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** Every event text the model's history holds now. */
function historyTexts(harness: Harness): string[] {
	return coreOf(harness)
		.history.snapshot()
		.filter((m) => m.role === "user")
		.map((m) => (m as { text: string }).text);
}

/** Nothing half-done: still proposed, not told, no task, nothing stored, no close audit. */
async function expectUntouched(
	harness: Harness,
	actionId: string,
	told: string,
	audit: string,
) {
	expect((await actionRow(harness, actionId)).status).toBe("proposed");
	expect(historyTexts(harness)).not.toContain(told);
	expect(await tasksOf(harness)).toEqual([]);
	expect(await contactRows(harness)).toEqual([]);
	expect(await auditCount(harness, audit)).toBe(0);
}

/** The call's end closes and settles the action exactly once (no closed-unsettled state). */
async function expectEndSettlesOnce(harness: Harness, actionId: string) {
	await harness.session.end("caller_hangup");
	expect((await actionRow(harness, actionId)).status).toBe("expired");
	expect(await auditCount(harness, "contact_details_saved_unverified")).toBe(1);
	expect(
		(await tasksOf(harness)).map((t) => [t.kind, t.title, t.body]),
	).toEqual([["review_unverified", REVIEW_TITLE, PROPOSED_BODY]]);
}

describe("Q (b, c): a mid-call close and its task are one unit", () => {
	test("noteLapsed: the task write fails once → the row is still proposed and the model is not told it lapsed", async () => {
		const call = await awaitedCall([{ events: say("Let me check.") }], {
			config: TTL,
		});
		h = call.h;
		h.services.clock.advance(200_000);
		await failNextTaskWrite(h.db);
		await reply(h, "Yes.").catch(() => undefined);
		await expectUntouched(
			h,
			call.actionId,
			READ_BACK_LAPSED(TOOL),
			"action_lapsed",
		);
		await expectEndSettlesOnce(h, call.actionId);
	});

	test("noteNeverHeard: the task write fails once → the row is still proposed and the model is not told", async () => {
		const call = await proposingCall([
			saveDetails(),
			{ events: say("One moment.") },
			{ events: say("One moment.") },
			{ events: say("Okay.") },
		]);
		h = call.h;
		await reply(h, "Yes.");
		await reply(h, "Yes."); // two unheard code repetitions: the next input closes it
		await failNextTaskWrite(h.db);
		await reply(h, "Yes.").catch(() => undefined);
		await expectUntouched(
			h,
			call.actionId,
			READ_BACK_NEVER_HEARD(TOOL),
			"read_back_never_heard",
		);
		await expectEndSettlesOnce(h, call.actionId);
	});
});
