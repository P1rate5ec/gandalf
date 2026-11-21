// Wave 3 tasks 3a/3b security review, finding T3-5 (Low; defence in depth) and the surviving
// mutant O38. The registry keeps a tier-3 tool's claimed `task_id` only when it names a task of
// THIS call whose kind is the change-notice kind (`appointment_change_notice`) or the tier-3
// fallback kind (`follow_up`), and which is still open. Any other id (the call's urgent or
// callback task, a closed task) is not kept: the registry writes its fallback task, so the
// request is never folded silently into another task. Only `data.task_id` is read (O38).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { tasks } from "../../../src/db/schema.js";
import { upsertTaskForCall } from "../../../src/services/intake.js";
import { isTaskOfCall } from "../../../src/services/tasks.js";
import {
	defineTool,
	type ToolContext,
	ToolRegistry,
	type ToolResult,
} from "../../../src/tools/registry.js";
import { fallbackTitle, SL2, tasksOfCall } from "../../support/tier3.js";
import { CallHarness } from "./harness.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

/** The tier-3 tool's result is built from a task the test wrote for the call first. */
async function open(
	result: (task_id: string) => ToolResult,
): Promise<{ call: CallHarness; set: (id: string) => void }> {
	let claimed = "";
	h = await CallHarness.open({
		registry: new ToolRegistry("public", [
			defineTool({
				name: "fake_change",
				scope: "public",
				description: "test",
				args: z.strictObject({}),
				tier: 3,
				execute: async (_ctx: ToolContext) => result(claimed),
			}),
		]),
	});
	return {
		call: h,
		set: (id) => {
			claimed = id;
		},
	};
}

async function taskOfKind(
	call: CallHarness,
	kind: "urgent" | "callback" | "appointment_change_notice" | "follow_up",
	title: string,
): Promise<string> {
	const { task_id } = await upsertTaskForCall(call.deps, call.callId, {
		kind,
		title,
		match: "none",
	});
	return task_id;
}

describe("T3-5: only a change-notice or fallback task of this call is kept", () => {
	// Kills: the review's reproduction, a tier-3 request folded into "Gas smell reported".
	test.each([
		["the call's urgent task", "urgent", "Urgent situation reported"],
		["the call's callback task", "callback", "Callback requested"],
	] as const)(
		"a task_id naming %s is not kept, and the fallback task is written",
		async (_label, kind, title) => {
			const { call, set } = await open((id) => ({
				status: "ok",
				data: { task_id: id },
			}));
			const other = await taskOfKind(call, kind, title);
			set(other);
			const result = await call.tool("fake_change", {});
			expect(result.data?.task_id).not.toBe(other);
			const rows = await tasksOfCall(call.deps, call.callId);
			expect(rows.map((row) => [row.kind, row.title]).sort()).toEqual(
				[
					[kind, title],
					["follow_up", fallbackTitle("fake_change")],
				].sort(),
			);
			expect(rows.find((row) => row.id === result.data?.task_id)?.title).toBe(
				fallbackTitle("fake_change"),
			);
			expect(result.speak).toBe(SL2[0]);
		},
	);

	// Kills: a kind filter that drops one of the two kinds a tier-3 request legitimately writes.
	test.each([
		["appointment_change_notice", "Caller asked to cancel an appointment"],
		["follow_up", "A caller request the team must handle: fake_change"],
	] as const)("a task of kind %s of this call is kept", async (kind, title) => {
		const { call, set } = await open((id) => ({
			status: "ok",
			data: { task_id: id },
		}));
		const own = await taskOfKind(call, kind, title);
		set(own);
		const result = await call.tool("fake_change", {});
		expect(result.data?.task_id).toBe(own);
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(1);
	});

	// Kills: a closed task named as the place the new request went (nobody would look at it).
	test("a change-notice task the owner already closed is not kept", async () => {
		const { call, set } = await open((id) => ({
			status: "ok",
			data: { task_id: id },
		}));
		const closed = await taskOfKind(
			call,
			"appointment_change_notice",
			"Caller asked to cancel an appointment",
		);
		await call.deps.db
			.update(tasks)
			.set({ status: "done" })
			.where(eq(tasks.id, closed));
		set(closed);
		const result = await call.tool("fake_change", {});
		expect(result.data?.task_id).not.toBe(closed);
		const kept = (await tasksOfCall(call.deps, call.callId)).find(
			(row) => row.id === result.data?.task_id,
		);
		expect(kept).toMatchObject({ kind: "follow_up", status: "open" });
	});

	// Kills: the service accepting any kind when the registry passes its list.
	test("isTaskOfCall with a kind list answers false for a task of another kind", async () => {
		const { call } = await open(() => ({ status: "ok" }));
		const urgent = await taskOfKind(
			call,
			"urgent",
			"Urgent situation reported",
		);
		const notice = await taskOfKind(
			call,
			"appointment_change_notice",
			"Caller asked to cancel an appointment",
		);
		const kinds = ["appointment_change_notice", "follow_up"] as const;
		expect(await isTaskOfCall(call.deps, call.callId, urgent, kinds)).toBe(
			false,
		);
		expect(await isTaskOfCall(call.deps, call.callId, notice, kinds)).toBe(
			true,
		);
	});
});

describe("O38: only data.task_id is read", () => {
	// Kills: the mutant that accepts `data.id` as well as `data.task_id`.
	test("a valid own task named as data.id is not taken as the request's task", async () => {
		const { call, set } = await open((id) => ({
			status: "ok",
			data: { id },
		}));
		const own = await taskOfKind(
			call,
			"appointment_change_notice",
			"Caller asked to cancel an appointment",
		);
		set(own);
		const result = await call.tool("fake_change", {});
		expect(result.data).toEqual({ task_id: expect.any(String) });
		expect(result.data?.task_id).not.toBe(own);
		expect(
			(await tasksOfCall(call.deps, call.callId)).map((row) => row.title),
		).toContain(fallbackTitle("fake_change"));
	});
});
