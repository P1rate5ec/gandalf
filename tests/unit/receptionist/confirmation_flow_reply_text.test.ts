// Wave 2 task 10: the reply text's own path (split from confirmation_flow.test.ts for size).
// A judged "agreed" stands only for replies on the agreement allow-list (coordinator's
// addition A); the reply reaches the judge and the caller's own history turn, and nowhere
// else: no audit, no log, no event line, no owner task (addition H); it reaches the check only
// after card redaction.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { tasks } from "../../../src/db/schema.js";
import {
	awaitedCall,
	contactRows,
	EVENT_TEXT,
	lastUserText,
	reply,
} from "./confirmation_flow_support.js";
import { actionRow, audits } from "./one_pending_support.js";
import { auditOf, type Harness } from "./support.js";

const TOOL = "save_caller_details";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

describe("the reply text (task 10)", () => {
	test("a judged agreed that names the action is hedged: nothing commits", async () => {
		const call = await awaitedCall([{ events: say("Take your time.") }], {
			judge: ["agreed"],
		});
		h = call.h;
		await reply(h, "Yes, cancel it.");
		expect(h.judge.requests).toHaveLength(1);
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			{
				tool_name: TOOL,
				verdict: "unclear",
				failed: false,
				via: "judge_hedged",
			},
		]);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		expect(await contactRows(h)).toEqual([]);
		expect(lastUserText(h.scripted.requests[1])).toBe(
			EVENT_TEXT.unclear_reply(TOOL),
		);
	});

	test("the reply reaches the judge and the caller's turn, never an audit, a log, an event line or an owner task", async () => {
		const warnings: unknown[] = [];
		const logger = {
			warn: (fields: Record<string, unknown>, message: string) =>
				warnings.push({ fields, message }),
		};
		const call = await awaitedCall([{ events: say("Take your time.") }], {
			judge: ["agreed"],
			logger,
		});
		h = call.h;
		const MARK = "quillfeather";
		await reply(h, "Sounds good, Quillfeather.");
		await h.session.end("caller_hangup");
		// Ruling K: the reply really went through the check.
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			{
				tool_name: TOOL,
				verdict: "unclear",
				failed: false,
				via: "judge_hedged",
			},
		]);
		// Positive control: the words did travel, to the judge and the caller's own turn.
		expect(h.judge.requests.map((r) => r.reply)).toEqual([
			"Sounds good, Quillfeather.",
		]);
		const request = h.scripted.requests[1];
		const userTexts = (request?.messages ?? []).flatMap((m) =>
			m.role === "user" ? [m.text] : [],
		);
		expect(userTexts).toContain("Sounds good, Quillfeather.");
		// Every system event line given to the model is free of it.
		const eventLines = userTexts.filter((t) => t.startsWith("["));
		expect(eventLines.length).toBeGreaterThan(0);
		for (const text of eventLines)
			expect(text.toLowerCase()).not.toContain(MARK);
		const audit = JSON.stringify((await auditOf(h.db)).map((a) => a.data));
		expect(audit.toLowerCase()).not.toContain(MARK);
		expect(JSON.stringify(warnings).toLowerCase()).not.toContain(MARK);
		const ownerTasks = await h.db.select().from(tasks);
		expect(JSON.stringify(ownerTasks).toLowerCase()).not.toContain(MARK);
	});

	test("a card number in the reply is removed before the check: never plain, the judge sees it redacted", async () => {
		const call = await awaitedCall([{ events: say("Take your time.") }], {
			judge: ["agreed"],
		});
		h = call.h;
		await reply(h, "Yes, 4111 1111 1111 1111");
		const [request] = h.judge.requests;
		expect(request?.reply).not.toMatch(/4111|1111/);
		expect(request?.reply).toContain("[card number removed]");
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			{
				tool_name: TOOL,
				verdict: "unclear",
				failed: false,
				via: "judge_hedged",
			},
		]);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
	});
});
