// Wave 3 task 3b (K-01, "tier 3 always yields an owner task"): the registry reduces EVERY tier-3
// outcome (a result, a throw, arguments that fail validation) to
// `{ status: "ok", code: "owner_task", data: { task_id }, speak }` before it is stored, and
// writes a task itself when the tool wrote none for this call. Nothing else of a tier-3 tool's
// result is returned or stored. Each case uses a local fake tier-3 tool unless it says "real".
//
// These cases are red after task 3a's implementation and green after task 3b's (one RED set).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { tasks } from "../../../src/db/schema.js";
import { upsertTaskForCall } from "../../../src/services/intake.js";
import {
	defineTool,
	type ToolContext,
	ToolRegistry,
	type ToolResult,
} from "../../../src/tools/registry.js";
import { tier3FallbackTaskTitle } from "../../../src/tools/registry_tier3.js";
import {
	auditOfCall,
	invocationsOfCall,
	SL2,
	SL3,
	SL4,
	tasksOfCall,
} from "../../support/tier3.js";
import { until } from "../../support/until.js";
import { CallHarness } from "./harness.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

type Run = (ctx: ToolContext) => Promise<ToolResult>;

/** A tier-3 tool whose `execute` is the test's. `fake_change` is a change request to the registry. */
const fake = (run: Run, name = "fake_change") =>
	defineTool({
		name,
		scope: "public",
		description: "test",
		args: z.strictObject({}),
		tier: 3,
		execute: (ctx) => run(ctx),
	});

async function open(
	run: Run,
	options: { from?: string | null; name?: string } = {},
): Promise<CallHarness> {
	h = await CallHarness.open({
		registry: new ToolRegistry("public", [
			fake(run, options.name),
			fake(async () => ({ status: "ok" }), "fake_other"),
			defineTool({
				name: "plain_read",
				scope: "public",
				description: "test",
				args: z.strictObject({}),
				tier: 0,
				execute: async () => ({
					status: "ok",
					data: { starts_at: "2030-01-08T15:00:00.000Z" },
					speak: "a tier-0 line",
				}),
			}),
		]),
		...(options.from === undefined ? {} : { from: options.from }),
	});
	return h;
}

/** Writes a task for the context's call the way a tier-3 tool does, and returns its id. */
async function ownTask(ctx: ToolContext, call_id = ctx.call.call_id) {
	const { task_id } = await upsertTaskForCall(ctx.deps, call_id, {
		kind: "appointment_change_notice",
		title: "Caller asked to cancel an appointment",
		match: "kind_and_title",
	});
	return task_id;
}

const fallbackTitle = (name: string) =>
	`A caller request the team must handle: ${name}`;

describe("W3 3b: a tier-3 result is reduced", () => {
	// Kills: a registry that passes a tier-3 tool's data, words or status through (a disclosure
	// by any tool that is later given tier 3).
	test("a tier-3 result is reduced to the owner-task outcome", async () => {
		let written = "";
		const call = await open(async (ctx) => {
			written = await ownTask(ctx);
			return {
				status: "ok",
				data: { task_id: written, starts_at: "2030-01-08T15:00:00.000Z" },
				speak: "secret",
			};
		});
		const result = await call.tool("fake_change", {});
		expect(result).toEqual({
			status: "ok",
			code: "owner_task",
			data: { task_id: written },
			speak: SL2[0],
		});
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(1);
	});

	// Kills: the reduction applied to what is returned but not to what is stored (the replay and
	// the owner's inspection page would show the tool's own data).
	test("the stored invocation holds the reduced result and a replay returns it", async () => {
		const call = await open(async (ctx) => ({
			status: "ok",
			data: { task_id: await ownTask(ctx), label: "Tuesday at ten" },
			speak: "secret",
		}));
		const first = await call.tool("fake_change", {}, "same-id");
		const [stored] = await invocationsOfCall(call.deps, call.callId);
		expect(stored?.result).toEqual(first);
		expect(JSON.stringify(stored?.result)).not.toContain("Tuesday");
		expect(JSON.stringify(stored?.result)).not.toContain("secret");
		const replay = await call.tool("fake_change", {}, "same-id");
		expect(replay).toEqual(first);
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(1);
		expect(await invocationsOfCall(call.deps, call.callId)).toHaveLength(1);
	});

	// Kills: session effects smuggled through a tier-3 result (a transfer or an end of call).
	test("effects, a code and any other field of the tool's result are dropped", async () => {
		const call = await open(async () => ({
			status: "ok",
			code: "cancelled",
			data: { appointments: [{ starts_at: "2030-01-08T15:00:00.000Z" }] },
			effects: [{ type: "transfer", target_e164: "+14165550199", reason: "x" }],
		}));
		const result = await call.tool("fake_change", {});
		expect(Object.keys(result).sort()).toEqual([
			"code",
			"data",
			"speak",
			"status",
		]);
		expect(result.code).toBe("owner_task");
		expect(Object.keys(result.data ?? {})).toEqual(["task_id"]);
		expect(JSON.stringify(result)).not.toContain("2030-01-08");
	});

	// Kills: a status other than ok let through for tier 3 (a refusal would tell the caller the
	// request was not taken, with no owner task behind it).
	test.each(["refused", "unavailable", "needs_correction", "error", "unknown"] as const)("a tier-3 tool that returns %s still yields the owner-task outcome and a task", async (status) => {
		const call = await open(async () => ({ status, code: "not_yours" }));
		const result = await call.tool("fake_change", {});
		expect(result).toMatchObject({
			status: "ok",
			code: "owner_task",
			speak: SL2[0],
		});
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(1);
	});

	// Kills: a tool's own words spoken (only the fixed tier-3 lines may be), and a fixed line of
	// the tool replaced when it is one of them.
	test("the tool's speak is kept only when it is one of the tier-3 lines", async () => {
		const kept = await open(async () => ({ status: "ok", speak: SL3[1] }));
		expect((await kept.tool("fake_change", {})).speak).toBe(SL3[1]);
		await kept.deps.close();
		const replaced = await open(async () => ({
			status: "ok",
			speak: `${SL2[0]} Your appointment is on Tuesday.`,
		}));
		expect((await replaced.tool("fake_change", {})).speak).toBe(SL2[0]);
	});

	// Kills: the list line chosen for every tool, or the change line for the listing tool.
	test("the fallback line is the listing line for get_my_appointments and the change line otherwise", async () => {
		const list = await open(async () => ({ status: "ok" }), {
			name: "get_my_appointments",
		});
		expect((await list.tool("get_my_appointments", {})).speak).toBe(SL3[0]);
		await list.deps.close();
		const change = await open(async () => ({ status: "ok" }));
		expect((await change.tool("fake_change", {})).speak).toBe(SL2[0]);
	});

	// Kills: the reduction applied to other tiers (a tier-0 answer replaced by an owner task).
	test("a tier-0 result is returned as the tool gave it and writes no task", async () => {
		const call = await open(async () => ({ status: "ok" }));
		expect(await call.tool("plain_read", {})).toEqual({
			status: "ok",
			data: { starts_at: "2030-01-08T15:00:00.000Z" },
			speak: "a tier-0 line",
		});
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(0);
	});
});

describe("W3 3b: the owner task of a tier-3 request", () => {
	// Kills: "always yields an owner task" left to each tool (a tool that forgets leaves nothing).
	test("a tier-3 tool that records no task gets one from the registry", async () => {
		const call = await open(async () => ({ status: "ok" }));
		const result = await call.tool("fake_change", {});
		const rows = await tasksOfCall(call.deps, call.callId);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: result.data?.task_id,
			kind: "follow_up",
			title: fallbackTitle("fake_change"),
			body: `Tool: fake_change. Call: ${call.callId}.`,
			status: "open",
		});
		expect(tier3FallbackTaskTitle("fake_change")).toBe(
			fallbackTitle("fake_change"),
		);
	});

	// Kills: a fallback of kind `callback` (it would promise a call back and feed callback
	// counts), or one title for every tool (the second request would overwrite the first).
	test("malformed calls to two tier-3 tools on one call give two tasks, and both tool names stay visible", async () => {
		const call = await open(async () => ({ status: "ok" }));
		await call.tool("fake_change", { appointment_id: "x" });
		await call.tool("fake_other", { appointment_id: "y" });
		const titles = async () =>
			(await tasksOfCall(call.deps, call.callId)).map((row) => row.title);
		expect((await titles()).sort()).toEqual(
			[fallbackTitle("fake_change"), fallbackTitle("fake_other")].sort(),
		);
		await call.tool("fake_change", { appointment_id: "z" });
		expect(await titles()).toHaveLength(2);
		for (const row of await tasksOfCall(call.deps, call.callId)) {
			expect(row.kind).toBe("follow_up");
			expect(row.kind).not.toBe("callback");
			// The arguments the model sent are the caller's or the model's words: never in the task.
			expect(`${row.title} ${row.body}`).not.toMatch(/\b[xyz]\b/);
		}
	});

	// Kills: a task id taken on the tool's word: another call's task named as this request's.
	test("a task_id naming another call's task is not kept", async () => {
		let foreign = "";
		const call = await open(async () => ({
			status: "ok",
			data: { task_id: foreign },
		}));
		const other = await call.otherCall("call-2", "+14165550177");
		foreign = await ownTask(await other.ctx());
		const result = await call.tool("fake_change", {});
		expect(result.data?.task_id).not.toBe(foreign);
		const rows = await tasksOfCall(call.deps, call.callId);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe(result.data?.task_id);
		expect(rows[0]?.title).toBe(fallbackTitle("fake_change"));
	});

	// Kills: a task id that is not a task at all passed on (a string, a number, an unknown id).
	test.each([
		["a word", "not-a-task"],
		["an unknown id", "00000000-0000-4000-8000-00000000dead"],
		["a number", 7],
		["nothing", undefined],
	])("a task_id that is %s is replaced by a task the registry wrote", async (_label, claimed) => {
		const call = await open(async () => ({
			status: "ok",
			data: { task_id: claimed },
		}));
		const result = await call.tool("fake_change", {});
		const rows = await tasksOfCall(call.deps, call.callId);
		expect(rows).toHaveLength(1);
		expect(result.data).toEqual({ task_id: rows[0]?.id });
	});

	// Kills: a throw answered `internal` with no task (the request is lost: invariant 7).
	test("a tier-3 tool that throws still yields a task and the fixed line", async () => {
		const call = await open(async () => {
			throw new Error("appointment 2030-01-08T15:00:00.000Z not found");
		});
		const result = await call.tool("fake_change", {});
		const rows = await tasksOfCall(call.deps, call.callId);
		expect(result).toEqual({
			status: "ok",
			code: "owner_task",
			data: { task_id: rows[0]?.id },
			speak: SL2[0],
		});
		expect(rows).toHaveLength(1);
		expect(JSON.stringify([result, rows])).not.toContain("2030-01-08");
		// The failure itself is still on record for the operator.
		expect(
			(await auditOfCall(call.deps, call.callId)).map((row) => row.action),
		).toContain("tool_failed");
	});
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
		expect(await h.auditActions()).not.toContain("appointment_change_requested");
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

describe("W3 3b: what is not reduced", () => {
	// Kills: the duplicate branch returning a stored or half-built tier-3 result unreduced, and a
	// second run of the tool.
	test("a tier-3 duplicate in progress returns the fixed error and nothing of the tool's", async () => {
		let release: () => void = () => {};
		let runs = 0;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const call = await open(async (ctx) => {
			runs++;
			await held;
			return { status: "ok", data: { task_id: await ownTask(ctx) } };
		});
		const first = call.tool("fake_change", {}, "dup");
		await until(() => runs === 1);
		const second = await call.tool("fake_change", {}, "dup");
		expect(second).toEqual({ status: "error", code: "duplicate_in_progress" });
		release();
		expect(await first).toMatchObject({ status: "ok", code: "owner_task" });
		expect(runs).toBe(1);
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(1);
	});

	// Kills: a task written for a call that does not exist (the bound-context refusal comes first).
	test("an unknown call still gives invalid_call, not a task", async () => {
		const call = await open(async () => ({ status: "ok" }));
		const ctx = await call.ctx();
		const result = await call.registry.execute(
			{
				...ctx,
				call: { ...ctx.call, call_id: "00000000-0000-4000-8000-00000000dead" },
			},
			"fake_change",
			{},
			"tc-x",
		);
		expect(result).toEqual({ status: "refused", code: "invalid_call" });
		expect(await call.deps.db.select().from(tasks)).toHaveLength(0);
	});

	// Kills: a reused tool_call_id answered with a tier-3 outcome (the refusal stays as it is).
	test("a tool_call_id reused for another tool is still refused, with no second task", async () => {
		const call = await open(async () => ({ status: "ok" }));
		await call.tool("fake_change", {}, "one-id");
		const reused = await call.tool("fake_other", {}, "one-id");
		expect(reused).toEqual({ status: "refused", code: "tool_call_id_reused" });
		expect(
			await call.deps.db
				.select()
				.from(tasks)
				.where(eq(tasks.callId, call.callId)),
		).toHaveLength(1);
	});

	// Kills: the audit row of the invocation recording the tool's own status or code.
	test("the tool_executed audit row records the reduced outcome", async () => {
		const call = await open(async () => ({ status: "refused", code: "secret_code" }));
		await call.tool("fake_change", {});
		const row = (await auditOfCall(call.deps, call.callId)).find(
			(item) => item.action === "tool_executed",
		);
		expect(row?.data).toEqual({
			tool_name: "fake_change",
			status: "ok",
			code: "owner_task",
		});
	});
});
