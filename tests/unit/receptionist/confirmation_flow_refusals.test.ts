// Wave 2 task 11, addition F (from Task 10's review): the reply flow's refusal branches. The
// awaited action stops being open while the judge decides (the judge here does that to the
// database, then answers): the commit is refused `expired` or `already_resolved`, or the close
// finds nothing to close. In each, nothing is committed or stored, the model is told the right
// event, and the caller is not told it succeeded. Pins of Task 10's flow: see the report for the
// mutations that turn them red.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type {
	ReplyJudge,
	ReplyJudgement,
} from "../../../src/adapters/reply_judge/port.js";
import { pendingActions } from "../../../src/db/schema.js";
import {
	awaitedCall,
	contactRows,
	reply,
	SAVED_LINE,
} from "./confirmation_flow_support.js";
import { actionRow, audits } from "./one_pending_support.js";
import {
	CONFIRMATION_CLOSED,
	READ_BACK_LAPSED,
	TOOL,
	userTexts,
} from "./reask_support.js";
import { auditActions, type Harness, said } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** A judge that runs `during` (against the harness), then answers `verdict`. */
function judgeThat(
	verdict: ReplyJudgement["verdict"],
	during: (harness: Harness) => Promise<void>,
): ReplyJudge & { calls: number; bind(harness: Harness): void } {
	let bound: Harness | undefined;
	const judge = {
		calls: 0,
		bind(harness: Harness) {
			bound = harness;
		},
		async judge(): Promise<ReplyJudgement> {
			judge.calls += 1;
			if (bound === undefined) throw new Error("judge not bound");
			await during(bound);
			return { verdict, failed: false };
		},
	};
	return judge;
}

async function closeAll(harness: Harness): Promise<void> {
	await harness.db
		.update(pendingActions)
		.set({ status: "superseded", resolvedAt: harness.services.clock.now() });
}

/** Nothing committed or stored, and nothing the caller heard says it was saved. */
async function expectNothingDone(events: Awaited<ReturnType<typeof reply>>) {
	if (h === undefined) throw new Error("no harness");
	const actions = await auditActions(h);
	expect(actions).not.toContain("action_committed");
	expect(actions).not.toContain("contact_details_confirmed");
	expect(await contactRows(h)).toEqual([]);
	expect(said(events)).not.toContain(SAVED_LINE);
	expect(said(events).join(" ").toLowerCase()).not.toContain("saved");
}

describe("the reply flow's refusal branches (addition F)", () => {
	test("a commit refused expired gives the model the lapsed event", async () => {
		const judge = judgeThat("agreed", async (harness) => {
			harness.services.clock.advance(200_000); // past the 180 s expiry
		});
		const call = await awaitedCall([{ events: say("Okay.") }], {
			reply_judge: judge,
		});
		h = call.h;
		judge.bind(h);
		const events = await reply(h, "Sounds good.");
		expect(judge.calls).toBe(1); // the check ran and agreed
		const [refused] = await audits(h, "action_refused");
		expect(refused?.data).toMatchObject({ code: "expired" });
		expect(userTexts(h.scripted.requests.at(-1)).at(-1)).toBe(
			READ_BACK_LAPSED(TOOL),
		);
		expect((await actionRow(h, call.actionId)).status).toBe("expired");
		await expectNothingDone(events);
	});

	test("a commit refused already_resolved gives the model the closed event", async () => {
		const judge = judgeThat("agreed", closeAll);
		const call = await awaitedCall([{ events: say("Okay.") }], {
			reply_judge: judge,
		});
		h = call.h;
		judge.bind(h);
		const events = await reply(h, "Sounds good.");
		expect(judge.calls).toBe(1);
		const [refused] = await audits(h, "action_refused");
		expect(refused?.data).toMatchObject({ code: "already_resolved" });
		expect(userTexts(h.scripted.requests.at(-1)).at(-1)).toBe(
			CONFIRMATION_CLOSED,
		);
		expect((await actionRow(h, call.actionId)).status).toBe("superseded");
		await expectNothingDone(events);
	});

	test.each([
		["declined", "Not quite."],
		["changed", "Not quite, it is Silva."],
	] as const)(
		"a %s reply whose close finds the action resolved gives the model the closed event",
		async (verdict, text) => {
			const judge = judgeThat(verdict, closeAll);
			const call = await awaitedCall([{ events: say("Okay.") }], {
				reply_judge: judge,
			});
			h = call.h;
			judge.bind(h);
			const events = await reply(h, text);
			expect(judge.calls).toBe(1);
			const actions = await auditActions(h);
			expect(actions).not.toContain("action_declined");
			expect(actions).not.toContain("action_superseded");
			expect(userTexts(h.scripted.requests.at(-1)).at(-1)).toBe(
				CONFIRMATION_CLOSED,
			);
			const row = await actionRow(h, call.actionId);
			expect(row.status).toBe("superseded");
			expect(row.result).toBeNull(); // the close wrote nothing
			await expectNothingDone(events);
		},
	);
});
