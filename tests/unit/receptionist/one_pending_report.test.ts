// Wave 2 task 9, coordinator's additions A and E. The wait, the record of hearings a turn made
// and their withdrawal live in the report body (applySpokenReport), so /spoken and an embedded
// report behave the same. A report is applied whole or not at all: a refused or failed report
// changes none of them, an equal repeat is a no-op, and a retry of a report that threw is
// applied in full. The report's writes (the turn's rewrite, the marking, the withdrawal) are one
// transaction. A withdrawn hearing makes a later confirmation refuse.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { contacts } from "../../../src/db/schema.js";
import { expectAwaitedYesIsChecked } from "./confirmation_flow_support.js";
import {
	actionRow,
	audits,
	blockHearingWrites,
	keptRegistry,
	lastAssistant,
	NAME_SENTENCE,
	type ProposingCall,
	proposingCall,
	report,
	saveDetails,
	unblockHearingWrites,
} from "./one_pending_support.js";
import {
	auditActions,
	collect,
	confirmLatest,
	type Harness,
	toolMessageOf,
} from "./support.js";

let pc: ProposingCall | undefined;
afterEach(async () => {
	await pc?.h.close();
	pc = undefined;
});

const count = async (h: Harness, action: string) =>
	(await audits(h, action)).length;

async function verifiedContacts(h: Harness) {
	return (await h.db.select().from(contacts)).filter(
		(c) => c.nameVerifiedAt !== null || c.phoneVerifiedAt !== null,
	);
}

/** Every word of `text` but the last `n`. */
const dropLast = (text: string, n: number) =>
	text.split(/\s+/).slice(0, -n).join(" ");

describe("a withdrawn hearing makes a later confirmation refuse (addition E)", () => {
	test("through registry.confirmAndCommit: read_back_not_spoken, nothing committed", async () => {
		const kept = keptRegistry();
		pc = await proposingCall([saveDetails(), { events: say("Okay.") }], {
			registry: kept.registry,
		});
		const { h, turnId, emitted, actionId } = pc;
		await report(h, turnId, emitted, false);
		await report(h, turnId, NAME_SENTENCE, true);
		// A caller turn after the hearing: without the withdrawal this confirmation would commit.
		await collect(
			h.session.handleInput({ kind: "speech", text: "Yes, that's right." }),
		);
		expect(await kept.confirm(h, actionId)).toMatchObject({
			status: "refused",
			code: "read_back_not_spoken",
		});
		expect(await auditActions(h)).not.toContain("action_committed");
		const row = await actionRow(h, actionId);
		expect(row.status).toBe("proposed");
		expect(row.readBackSpokenAt).toBeNull();
		expect(await verifiedContacts(h)).toHaveLength(0);
	});

	// Task 10 (ruling I): the model has no confirm tool. Its confirm_action call is unknown_tool,
	// and the caller's "yes" is not an awaited reply (the hearing was withdrawn), so nothing commits.
	test("through the model's confirm_action: unknown_tool, nothing committed", async () => {
		pc = await proposingCall([
			saveDetails(),
			confirmLatest("c1"),
			{ events: say("Okay.") },
		]);
		const { h, turnId, emitted, actionId } = pc;
		await report(h, turnId, emitted, false);
		await report(h, turnId, NAME_SENTENCE, true);
		await collect(
			h.session.handleInput({ kind: "speech", text: "Yes, that's right." }),
		);
		expect(
			JSON.parse(toolMessageOf(h.scripted.requests[2], "confirm_action")),
		).toEqual({ status: "refused", code: "unknown_tool" });
		expect((await audits(h, "tool_unknown")).map((a) => a.data)).toEqual([
			{ attempted_name_length: "confirm_action".length, scope: "public" },
		]);
		// The withdrawn hearing left nothing awaited: the reply was never checked.
		expect(await auditActions(h)).not.toContain("reply_checked");
		// Ruling K: the wait was really set and then cleared by the shorter report, and on a
		// read-back still heard the same kind of yes is checked and commits.
		expect(await count(h, "reply_awaited")).toBe(1);
		expect(await count(h, "reply_wait_cleared")).toBe(1);
		await expectAwaitedYesIsChecked();
		expect(await auditActions(h)).not.toContain("action_committed");
		const row = await actionRow(h, actionId);
		expect(row.status).toBe("proposed");
		expect(row.readBackSpokenAt).toBeNull();
		expect(await verifiedContacts(h)).toHaveLength(0);
	});
});

describe("a report is applied whole or not at all (addition A)", () => {
	test("an equal repeated report audits reply_awaited once and does not clear the wait", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted, actionId } = pc;
		expect(await report(h, turnId, emitted, false)).toEqual({ ok: true });
		expect(await report(h, turnId, emitted, false)).toEqual({ ok: true });
		expect(await count(h, "reply_awaited")).toBe(1);
		expect(await count(h, "reply_wait_cleared")).toBe(0);
		expect(await count(h, "read_back_spoken")).toBe(1);
		// The same for a repeated shorter report: one clearing, one withdrawal.
		await report(h, turnId, NAME_SENTENCE, true);
		await report(h, turnId, NAME_SENTENCE, true);
		expect(await count(h, "reply_wait_cleared")).toBe(1);
		expect(await count(h, "read_back_spoken_withdrawn")).toBe(1);
		expect(await count(h, "reply_awaited")).toBe(1);
		expect((await actionRow(h, actionId)).readBackSpokenAt).toBeNull();
	});

	test("a report refused as longer than the last one sets no wait and marks nothing", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted, actionId } = pc;
		expect(await report(h, turnId, NAME_SENTENCE, true)).toEqual({ ok: true });
		expect(await report(h, turnId, emitted, false)).toEqual({
			ok: false,
			code: "not_shorter",
		});
		expect(await auditActions(h)).not.toContain("reply_awaited");
		expect((await actionRow(h, actionId)).readBackSpokenAt).toBeNull();
	});

	test("a refused report (not a prefix, unknown turn) neither clears the wait nor withdraws the hearing", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted, actionId } = pc;
		await report(h, turnId, emitted, false);
		const heard = await actionRow(h, actionId);
		expect(await report(h, turnId, "We do patios.", true)).toEqual({
			ok: false,
			code: "not_a_prefix",
		});
		expect(await report(h, "turn-99", NAME_SENTENCE, true)).toEqual({
			ok: false,
			code: "unknown_turn",
		});
		expect(await count(h, "reply_wait_cleared")).toBe(0);
		expect(await count(h, "read_back_spoken_withdrawn")).toBe(0);
		expect((await actionRow(h, actionId)).readBackSpokenAt).toEqual(
			heard.readBackSpokenAt,
		);
		// The wait still stands: a later accepted shorter report is what clears it.
		await report(h, turnId, NAME_SENTENCE, true);
		expect(await count(h, "reply_wait_cleared")).toBe(1);
	});

	test("the report body itself (applySpokenReport, the embedded route) sets, clears and withdraws", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted, actionId } = pc;
		const apply = (text: string, was_interrupted: boolean) =>
			h.session.applySpokenReport(turnId, { text, was_interrupted });
		expect(await apply(emitted, false)).toEqual({ ok: true });
		expect(await count(h, "reply_awaited")).toBe(1);
		expect(await apply(NAME_SENTENCE, true)).toEqual({ ok: true });
		expect(await count(h, "reply_wait_cleared")).toBe(1);
		expect(await count(h, "read_back_spoken_withdrawn")).toBe(1);
		expect((await actionRow(h, actionId)).readBackSpokenAt).toBeNull();
	});

	test("a late report for an earlier proposing turn, after the caller spoke again, does not make it awaited", async () => {
		// Turn 2 says nothing; any turn ends the wait, so a late report cannot bring it back.
		pc = await proposingCall([saveDetails(), { events: say("") }]);
		const { h, turnId, emitted, actionId } = pc;
		await collect(h.session.handleInput({ kind: "speech", text: "Hm." }));
		expect(await report(h, turnId, emitted, false)).toEqual({ ok: true });
		// The hearing is recorded; the wait is not.
		expect((await actionRow(h, actionId)).readBackSpokenAt).not.toBeNull();
		expect(await auditActions(h)).not.toContain("reply_awaited");
	});

	test("model words before the read-back count toward its end", async () => {
		// K-03 drops the second sentence; "Got it." is spoken before the read-back.
		pc = await proposingCall([
			saveDetails("s1", "Got it. Your details are saved."),
		]);
		const { h, turnId, emitted, content } = pc;
		expect(emitted.startsWith(`Got it. ${content}`)).toBe(true); // precondition
		await report(h, turnId, `Got it. ${content} Is`, true);
		expect(await count(h, "reply_awaited")).toBe(1);
		// One word short of the content's end: the wait is cleared.
		await report(h, turnId, `Got it. ${dropLast(content, 1)}`, true);
		expect(await count(h, "reply_wait_cleared")).toBe(1);
	});
});

describe("the report's writes are one transaction (addition E)", () => {
	test("when the marking throws, the stored turn, the hearing and the wait are unchanged; the retry is applied in full", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted, content, actionId } = pc;
		await blockHearingWrites(h);
		await expect(report(h, turnId, `${content} Is`, true)).rejects.toThrow();
		expect(await lastAssistant(h)).toEqual({
			text: emitted,
			was_interrupted: false,
		});
		expect((await actionRow(h, actionId)).readBackSpokenAt).toBeNull();
		expect(await auditActions(h)).not.toContain("reply_awaited");
		await unblockHearingWrites(h);
		expect(await report(h, turnId, `${content} Is`, true)).toEqual({
			ok: true,
		});
		expect(await lastAssistant(h)).toEqual({
			text: `${content} Is`,
			was_interrupted: true,
		});
		expect((await actionRow(h, actionId)).readBackSpokenAt).not.toBeNull();
		expect(await count(h, "read_back_spoken")).toBe(1);
		expect(await count(h, "reply_awaited")).toBe(1);
	});

	test("when the withdrawal throws, the stored turn, the hearing and the wait stand; the retry is applied in full", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted, actionId } = pc;
		await report(h, turnId, emitted, false);
		const heard = await actionRow(h, actionId);
		expect(heard.readBackSpokenAt).not.toBeNull(); // precondition
		await blockHearingWrites(h);
		await expect(report(h, turnId, NAME_SENTENCE, true)).rejects.toThrow();
		expect(await lastAssistant(h)).toEqual({
			text: emitted,
			was_interrupted: false,
		});
		expect((await actionRow(h, actionId)).readBackSpokenAt).toEqual(
			heard.readBackSpokenAt,
		);
		expect(await auditActions(h)).not.toContain("read_back_spoken_withdrawn");
		expect(await auditActions(h)).not.toContain("reply_wait_cleared");
		await unblockHearingWrites(h);
		expect(await report(h, turnId, NAME_SENTENCE, true)).toEqual({ ok: true });
		expect(await lastAssistant(h)).toEqual({
			text: NAME_SENTENCE,
			was_interrupted: true,
		});
		expect((await actionRow(h, actionId)).readBackSpokenAt).toBeNull();
		expect(await count(h, "read_back_spoken_withdrawn")).toBe(1);
		expect(await count(h, "reply_wait_cleared")).toBe(1);
	});
});
