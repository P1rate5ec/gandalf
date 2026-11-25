// Moved unchanged from public_tools.test.ts (wave 2 task 12, ruling G: that file was over 400
// lines): the callback, message, transfer, urgent and end cases.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { calls, outboundMessages, tasks } from "../../../src/db/schema.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
const closed = new WeakSet<CallHarness>();
afterEach(async () => {
	// Some tests reopen h with another config; each harness is closed once.
	if (h !== undefined && !closed.has(h)) {
		closed.add(h);
		await h.deps.close();
	}
});

describe("callback, messages, transfer, urgent, end", () => {
	test("request_callback is one task per call", async () => {
		h = await CallHarness.open();
		await h.tool("request_callback", { reason: "roof" });
		await h.tool("request_callback", {
			reason: "roof and gutters",
			preferred_time_text: "after 5",
		});
		const rows = await h.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "callback"));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.body).toContain("after 5");
	});

	test("request_confirmation_message: disabled by default; enabled queues for approval, never sends", async () => {
		h = await CallHarness.open();
		expect(
			await h.tool("request_confirmation_message", { channel: "sms" }),
		).toEqual({ status: "unavailable", code: "messaging_not_enabled" });
		closed.add(h);
		await h.deps.close();
		h = await CallHarness.open({ config: { messaging: { enabled: true } } });
		expect(
			await h.tool("request_confirmation_message", { channel: "sms" }),
		).toMatchObject({ code: "needs_contact_details" });
		await h.saveContact();
		const queued = await h.tool("request_confirmation_message", {
			channel: "sms",
		});
		expect(queued).toMatchObject({ status: "ok", code: "queued_for_approval" });
		expect(queued.speak).not.toMatch(/\bsent\b(?! to you once)/);
		const [message] = await h.deps.db.select().from(outboundMessages);
		expect(message).toMatchObject({
			status: "pending_approval",
			toAddress: "+14165550101",
			sentAt: null,
		});
	});

	test("transfer_to_human: no target means unavailable; the target comes only from config (T-18)", async () => {
		h = await CallHarness.open();
		expect(
			await h.tool("transfer_to_human", { reason: "caller_request" }),
		).toMatchObject({
			status: "unavailable",
			code: "no_transfer_target",
			effects: [{ type: "caller_asked_for_human" }],
		});
		closed.add(h);
		await h.deps.close();
		h = await CallHarness.open({
			config: { handoff: { transfer_target_e164: "+14165559999" } },
		});
		const result = await h.tool("transfer_to_human", { reason: "urgent" });
		expect(result.effects).toEqual([
			{ type: "caller_asked_for_human" },
			{ type: "transfer", target_e164: "+14165559999", reason: "urgent" },
		]);
		expect(
			await h.tool("transfer_to_human", {
				reason: "urgent",
				target_e164: "+19005550000",
			}),
		).toMatchObject({ status: "needs_correction" });
	});

	test("report_urgent_situation flags the call, raises a high-priority task and speaks the script", async () => {
		h = await CallHarness.open({
			config: { emergency: { script_text: "Hang up and call 911 now." } },
		});
		const result = await h.tool("report_urgent_situation", {
			summary: "smells gas",
		});
		expect(result.effects).toEqual([{ type: "mark_urgent" }]);
		expect(result.speak).toBe("Hang up and call 911 now.");
		const [call] = await h.deps.db.select().from(calls);
		expect(call?.urgent).toBe(true);
		const [task] = await h.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "urgent"));
		expect(task?.priority).toBe(2);
	});

	test("end_call returns the end effect", async () => {
		h = await CallHarness.open();
		expect(
			await h.tool("end_call", { reason: "conversation_complete" }),
		).toEqual({
			status: "ok",
			speak: "Thanks for calling. Take care, goodbye.",
			effects: [{ type: "end_call", reason: "conversation_complete" }],
		});
	});
});
