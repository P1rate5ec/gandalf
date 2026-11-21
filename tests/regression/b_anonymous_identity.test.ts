import { expect, test } from "vitest";
import { calls, contacts } from "../../src/db/schema.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";

// SessionCore.toolContext() passes params.from_e164 unvalidated; startCall stores null for it.
test("POC-4: a non-E.164 caller ID string (e.g. 'anonymous') becomes a shared identity across callers", async () => {
	const first = await CallHarness.open({
		config: SCHEDULING_CONFIG,
		from: "anonymous",
	});
	try {
		const s = await first.proposeAndConfirm("save_caller_details", {
			full_name: "Ana Lima",
			use_caller_id_as_phone: true,
		});
		console.log("save:", JSON.stringify(s));
		const b = await first.proposeAndConfirm("book_appointment", {
			starts_at: "2030-01-08T15:00:00.000Z",
			purpose: "private visit",
		});
		console.log("book:", b.status);
		console.log(
			"call rows from_e164:",
			JSON.stringify(
				(await first.deps.db.select().from(calls)).map((c) => c.fromE164),
			),
		);
		console.log(
			"contacts:",
			JSON.stringify(
				(await first.deps.db.select().from(contacts)).map((c) => [
					c.fullName,
					c.phoneE164,
					c.phoneVerifiedAt !== null,
				]),
			),
		);
		const stranger = await first.otherCall("call-2", "anonymous");
		const listed = await stranger.tool("get_my_appointments", {});
		console.log("other anonymous caller sees:", JSON.stringify(listed));
		// W3 3a (K-01, K-08): nothing is listed on a call; the request is an owner task. With no
		// valid caller ID and nothing confirmed on the stranger's call, the line asks for a number.
		expect(listed).toEqual({
			status: "ok",
			code: "owner_task",
			data: { task_id: (await stranger.tasks())[0]?.id },
			speak:
				"I'll pass that to the team. What's the best number for them to reach you on?",
		});
		expect(JSON.stringify(listed)).not.toMatch(/2030-01-08|private visit/);
		expect((await stranger.tasks())[0]?.body).toMatch(/^No caller ID\. /);
		// Added (regression copy): "use the number I'm calling from" with no valid caller ID needs correction.
		expect(s.status).toBe("needs_correction");
		const stored = await first.deps.db.select().from(contacts);
		expect(stored.some((c) => c.phoneE164 === "anonymous")).toBe(false);
	} finally {
		await first.deps.close();
	}
});
