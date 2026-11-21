// Wave 3 task 3b (K-01): a call to a REAL tier-3 tool whose arguments fail validation does not
// run the tool, and the registry still answers it with the owner-task outcome and writes its
// fallback task (one per tool name per call). Split from w3_registry_tier3.test.ts (file size).
// These cases are red after task 3a's implementation and green after task 3b's (one RED set).
import { afterEach, describe, expect, test } from "vitest";
import { fallbackTitle, SL2, SL4, tasksOfCall } from "../../support/tier3.js";
import { CallHarness } from "./harness.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

describe("W3 3b: malformed tier-3 calls", () => {
	// Kills: `invalid_arguments` with the issues (the model would retry with ids, and the caller's
	// request would wait on the model getting the shape right).
	test("a tier-3 call with malformed arguments still yields an owner task (real cancel_appointment)", async () => {
		h = await CallHarness.open();
		const result = await h.tool("cancel_appointment", { appointment_id: "x" });
		expect(result).toMatchObject({
			status: "ok",
			code: "owner_task",
			speak: SL2[0],
		});
		expect(JSON.stringify(result)).not.toContain("invalid_arguments");
		expect(JSON.stringify(result)).not.toContain("issues");
		const rows = await tasksOfCall(h.deps, h.callId);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.title).toBe(fallbackTitle("cancel_appointment"));
		// The tool did not run: no change request of its own was recorded.
		expect(await h.auditActions()).not.toContain(
			"appointment_change_requested",
		);
	});

	// Kills: the usual line for a caller the team cannot reach, on the malformed path.
	test("a malformed tier-3 call with no caller ID and nothing confirmed promises nothing", async () => {
		h = await CallHarness.open({ from: null });
		const cancel = await h.tool("cancel_appointment", { appointment_id: "x" });
		const list = await h.tool("get_my_appointments", { all: true });
		expect(cancel.speak).toBe(SL4[0]);
		expect(list.speak).toBe(SL4[0]);
		expect(cancel.code).toBe("owner_task");
		expect(await tasksOfCall(h.deps, h.callId)).toHaveLength(2);
	});

	// Kills: the variant never reached on the malformed path (the same words twice in a row).
	test("a second malformed call to the same tool speaks the variant", async () => {
		h = await CallHarness.open();
		await h.tool("reschedule_appointment", { appointment_id: "x" });
		const again = await h.tool("reschedule_appointment", {
			appointment_id: "x",
		});
		expect(again.speak).toBe(SL2[1]);
		expect(await tasksOfCall(h.deps, h.callId)).toHaveLength(1);
	});
});
