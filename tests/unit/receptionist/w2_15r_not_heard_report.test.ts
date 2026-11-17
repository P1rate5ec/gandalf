// Task 15 rebuild (D-027), EC-6 / W2-3: a "not heard" spoken report that cannot be stored still
// clears the wait it was meant to clear. A full report made the details read-back the awaited one;
// a later, shorter report for that turn says the transport stopped inside the read-back's content,
// so the caller never heard it to its end. When that report's writes fail (a non-outage error; and
// separately an outage), the wait must still end: a "Yes." that follows is not taken as agreement.
// Today a non-outage failure rethrows before the wait is cleared, and the "Yes." commits.
//
// The failure is injected with the task 9 trigger (`blockHearingWrites`: any change to a pending
// action's read_back_spoken_at raises SQLSTATE P0001, not an outage); the shorter report's
// withdrawal of the hearing is such a change, so its whole transaction rolls back. The commit
// itself does not touch that column, so the trigger does not stop a commit.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { contactRows, reply } from "./confirmation_flow_support.js";
import {
	actionRow,
	blockHearingWrites,
	lastAssistant,
	type ProposingCall,
	proposingCall,
	report,
	saveDetails,
} from "./one_pending_support.js";
import { auditActions, type Harness } from "./support.js";

let pc: ProposingCall | undefined;
afterEach(async () => {
	pc?.h.outage.goUp();
	await pc?.h.close();
	pc = undefined;
});

/** The read-back content without its last word: a word-prefix that stops inside the content. */
function cutInsideContent(content: string): string {
	return content.split(" ").slice(0, -1).join(" ");
}

/** A proposal whose read-back the transport reported heard to the end: it is now awaited. */
async function awaitedDetails(): Promise<ProposingCall> {
	pc = await proposingCall([
		saveDetails(),
		{ events: say("Okay.") },
		{ events: say("Okay.") },
	]);
	expect(await report(pc.h, pc.turnId, pc.emitted, false)).toEqual({
		ok: true,
	});
	expect(await auditActions(pc.h)).toContain("reply_awaited"); // setup guard
	return pc;
}

/** The caller's "Yes." did not commit the details: nothing confirmed, nothing verified. */
async function expectYesNotTaken(h: Harness, actionId: string) {
	await reply(h, "Yes.");
	expect((await actionRow(h, actionId)).status).not.toBe("confirmed");
	expect(await auditActions(h)).not.toContain("action_committed");
	expect(
		(await contactRows(h)).filter(
			(c) => c.nameVerifiedAt !== null || c.phoneVerifiedAt !== null,
		),
	).toEqual([]);
}

describe("EC-6 (W2-3): a not-heard report that cannot be stored still clears the wait", () => {
	test("EC-6a: the shorter report's writes fail with a non-outage error: the following Yes. is not agreement", async () => {
		const { h, turnId, emitted, content, actionId } = await awaitedDetails();
		await blockHearingWrites(h);
		// The report may reject (the write failed) or resolve; either way it was not stored.
		await report(h, turnId, cutInsideContent(content), true).catch(
			() => undefined,
		);
		// Precondition: the injected failure rolled the report's writes back.
		expect((await lastAssistant(h)).text).toBe(emitted);
		expect((await actionRow(h, actionId)).readBackSpokenAt).not.toBeNull();
		await expectYesNotTaken(h, actionId);
	});

	test("EC-6b (regression pin): the shorter report meets an outage: the following Yes. is not agreement", async () => {
		const { h, turnId, content, actionId } = await awaitedDetails();
		h.outage.goDown();
		await report(h, turnId, cutInsideContent(content), true).catch(
			() => undefined,
		);
		h.outage.goUp();
		await expectYesNotTaken(h, actionId);
	});

	test("EC-6 control (regression pin): with no shorter report the same Yes. commits, so the proofs above can fail", async () => {
		const { h, actionId } = await awaitedDetails();
		await reply(h, "Yes.");
		expect((await actionRow(h, actionId)).status).toBe("confirmed");
	});
});
