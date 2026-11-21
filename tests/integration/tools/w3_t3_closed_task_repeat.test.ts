// Wave 3 tasks 3a/3b security review, finding T3-6 (Low). A repeat of a tier-3 request after the
// owner closed its task updated the closed task and left it closed, so the line "I've passed that
// to the team as well" named a hand-over no open task held. Now a repeat after the task was closed
// opens a NEW task (the closed one is not touched), and a repeat while it is open still updates
// the one open task. The same holds for the registry's own fallback task.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { tasks } from "../../../src/db/schema.js";
import { defineTool, ToolRegistry } from "../../../src/tools/registry.js";
import { fallbackTitle, SL2, tasksOfCall } from "../../support/tier3.js";
import { CallHarness } from "./harness.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

async function close(
	call: CallHarness,
	id: string | undefined,
	status: "done" | "cancelled",
) {
	await call.deps.db
		.update(tasks)
		.set({ status })
		.where(eq(tasks.id, id ?? ""));
}

describe("T3-6: a repeat after the owner closed the change-notice task", () => {
	// Kills: the review's reproduction P5 (one task, still done, after the second request).
	test.each(["done", "cancelled"] as const)(
		"closed as %s: the repeat opens a new task and leaves the closed one as it was",
		async (status) => {
			h = await CallHarness.open();
			const first = await h.tool("cancel_appointment", {});
			const firstId = first.data?.task_id as string;
			await close(h, firstId, status);
			const [before] = await tasksOfCall(h.deps, h.callId);
			const second = await h.tool("cancel_appointment", {});
			expect(second.data?.task_id).not.toBe(firstId);
			const rows = await tasksOfCall(h.deps, h.callId);
			expect(rows.map((row) => [row.id, row.status])).toEqual([
				[firstId, status],
				[second.data?.task_id, "open"],
			]);
			// The closed task is not rewritten (its body and its time stay as the owner left them).
			expect(rows[0]).toEqual(before);
			expect(rows[1]).toMatchObject({
				kind: "appointment_change_notice",
				title: "Caller asked to cancel an appointment",
			});
			// The line stays truthful: the request was passed on again, to a task that is open.
			expect(second.speak).toBe(SL2[1]);
		},
	);

	// Kills: a fix that makes every repeat a new task (the flood bound of T3-11 is one per kind).
	test("a repeat while the task is open still updates that one task", async () => {
		h = await CallHarness.open();
		const first = await h.tool("cancel_appointment", {});
		const second = await h.tool("cancel_appointment", {});
		expect(second.data?.task_id).toBe(first.data?.task_id);
		expect(await tasksOfCall(h.deps, h.callId)).toHaveLength(1);
	});

	// Kills: the in_progress status counted as closed (the owner is working on that task).
	test("a task the owner set in_progress is updated, not duplicated", async () => {
		h = await CallHarness.open();
		const first = await h.tool("reschedule_appointment", {});
		await h.deps.db
			.update(tasks)
			.set({ status: "in_progress" })
			.where(eq(tasks.id, first.data?.task_id as string));
		const second = await h.tool("reschedule_appointment", {});
		expect(second.data?.task_id).toBe(first.data?.task_id);
		const rows = await tasksOfCall(h.deps, h.callId);
		expect(rows.map((row) => row.status)).toEqual(["in_progress"]);
	});
});

describe("T3-6: the registry's fallback task after the owner closed it", () => {
	// Kills: the fallback write still matching a closed task by kind and title.
	test("a tier-3 tool that writes nothing: the repeat after closing opens a new fallback task", async () => {
		h = await CallHarness.open({
			registry: new ToolRegistry("public", [
				defineTool({
					name: "fake_change",
					scope: "public",
					description: "test",
					args: z.strictObject({}),
					tier: 3,
					execute: async () => ({ status: "ok" }),
				}),
			]),
		});
		const first = await h.tool("fake_change", {});
		await close(h, first.data?.task_id as string, "done");
		const second = await h.tool("fake_change", {});
		expect(second.data?.task_id).not.toBe(first.data?.task_id);
		const rows = await tasksOfCall(h.deps, h.callId);
		expect(rows.map((row) => [row.title, row.status])).toEqual([
			[fallbackTitle("fake_change"), "done"],
			[fallbackTitle("fake_change"), "open"],
		]);
	});
});
