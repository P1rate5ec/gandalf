// Wave 3 tasks 3a/3b security review, finding T3-3 (Low; invariant 7; the implementer's defect 3).
// A failing task write inside the tier-3 reduction, or a tool that resolves null or a non-object,
// left the invocation `in_progress` for good: every replay answered `duplicate_in_progress`, no
// owner task existed, and the error left the registry.
//
// The rule pinned here: the reduction never throws out of the registry and never leaves an
// invocation in flight. When the owner's task cannot be written, the invocation is completed with
// the registry's existing failed-write outcome (`notCompleted`: status error, code internal, the
// fixed "didn't go through" line, H1), backed by the H1 callback task when that write still works;
// the failure is audited with the tool's name and the error's class only; a replay returns the
// stored result. The whole call is in tests/e2e/w3_t3_reduction_failure_call.test.ts.
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
	defineTool,
	type ToolContext,
	ToolRegistry,
	type ToolResult,
} from "../../../src/tools/registry.js";
import {
	auditOfCall,
	fallbackTitle,
	invocationsOfCall,
	SL2,
	tasksOfCall,
} from "../../support/tier3.js";
import { CallHarness } from "./harness.js";

/** OUTCOME.not_completed, written out: the registry's existing line for a write that failed. */
const NOT_COMPLETED =
	"I'm sorry, that didn't go through. Someone from the team will follow up with you.";
/** The H1 task title behind a spoken `not_completed` (FOLLOW_UP_TASK_TITLE). */
const H1_TITLE = "A request did not go through on the call";
/** Made of parts at run time: a word that must reach no stored row (the database error's text). */
const SENTINEL = ["SENT", "T33", "FAULT"].join("");

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

type Run = (ctx: ToolContext) => Promise<unknown>;

const tool = (name: string, tier: 0 | 3, run: Run) =>
	defineTool({
		name,
		scope: "public",
		description: "test",
		args: z.strictObject({}),
		tier,
		execute: (ctx) => run(ctx) as Promise<ToolResult>,
	});

async function open(run: Run, options: { real?: boolean } = {}) {
	h = await CallHarness.open(
		options.real === true
			? {}
			: {
					registry: new ToolRegistry("public", [
						tool("fake_change", 3, run),
						tool("plain_read", 0, run),
					]),
				},
	);
	return h;
}

/** Every insert into `tasks` raises (a non-outage error), or every one but a `callback` task. */
async function blockTaskInserts(
	call: CallHarness,
	except_callback = false,
): Promise<void> {
	const guard = except_callback
		? `if new.kind <> 'callback' then raise exception '${SENTINEL}'; end if; return new;`
		: `raise exception '${SENTINEL}';`;
	await call.deps.db.execute(
		sql.raw(
			`create function w3t3_block() returns trigger language plpgsql as $$ begin ${guard} end $$`,
		),
	);
	await call.deps.db.execute(
		sql.raw(
			"create trigger w3t3_block before insert on tasks for each row execute function w3t3_block()",
		),
	);
}

async function unblock(call: CallHarness): Promise<void> {
	await call.deps.db.execute(sql.raw("drop trigger w3t3_block on tasks"));
}

async function storedOf(call: CallHarness) {
	return (await invocationsOfCall(call.deps, call.callId)).map((row) => ({
		status: row.status,
		result: row.result,
	}));
}

describe("T3-3: the owner's task cannot be written", () => {
	// Kills: the reduction outside any guard (the error leaves execute, the row stays in_progress).
	test("the real cancel_appointment: a closed failure, completed, audited, no throw", async () => {
		const call = await open(async () => ({}), { real: true });
		await blockTaskInserts(call);
		const result = await call.tool("cancel_appointment", {}, "same-id");
		expect(result).toEqual({
			status: "error",
			code: "internal",
			speak: NOT_COMPLETED,
		});
		expect(await storedOf(call)).toEqual([{ status: "error", result }]);
		const rows = await auditOfCall(call.deps, call.callId);
		const failed = rows.filter((row) => row.action === "tier3_task_failed");
		expect(failed.map((row) => row.data)).toEqual([
			{
				tool_name: "cancel_appointment",
				error_class: expect.any(String),
				follow_up_written: false,
			},
		]);
		expect(rows.find((row) => row.action === "tool_executed")?.data).toEqual({
			tool_name: "cancel_appointment",
			status: "error",
			code: "internal",
		});
		expect(JSON.stringify(rows)).not.toContain(SENTINEL);
		expect(JSON.stringify(await storedOf(call))).not.toContain(SENTINEL);
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(0);
	});

	// Kills: a replay that answers duplicate_in_progress after the fault, for good (the review's pin).
	test("a replay after the fault returns the stored failure, also once the fault is gone", async () => {
		const call = await open(async () => ({}), { real: true });
		await blockTaskInserts(call);
		const first = await call.tool("cancel_appointment", {}, "same-id");
		expect(await call.tool("cancel_appointment", {}, "same-id")).toEqual(first);
		await unblock(call);
		const replay = await call.tool("cancel_appointment", {}, "same-id");
		expect(replay).toEqual(first);
		expect(replay).not.toEqual({
			status: "error",
			code: "duplicate_in_progress",
		});
		expect(await invocationsOfCall(call.deps, call.callId)).toHaveLength(1);
	});

	// Kills: a spoken "didn't go through ... the team will follow up" with no H1 task when one
	// could be written, and a "passed to the team" line when the request's own task was not.
	test("when only the callback task can be written, the H1 task backs the failure line", async () => {
		const call = await open(async () => ({}), { real: true });
		await blockTaskInserts(call, true);
		const result = await call.tool("cancel_appointment", {});
		expect(result.speak).toBe(NOT_COMPLETED);
		expect(result.speak).not.toBe(SL2[0]);
		const rows = await tasksOfCall(call.deps, call.callId);
		expect(rows.map((row) => [row.kind, row.title, row.body])).toEqual([
			[
				"callback",
				H1_TITLE,
				`Tool: cancel_appointment. Outcome: error/internal. Call: ${call.callId}.`,
			],
		]);
		const failed = (await auditOfCall(call.deps, call.callId)).find(
			(row) => row.action === "tier3_task_failed",
		);
		expect(failed?.data).toMatchObject({ follow_up_written: true });
	});

	// Kills: the same guard missing for a fake tier-3 tool that wrote nothing (the registry's own
	// fallback write is the one that fails).
	test("a tier-3 tool that wrote nothing, with the fallback write failing: the same closed failure", async () => {
		const call = await open(async () => ({ status: "ok" }));
		await blockTaskInserts(call);
		const result = await call.tool("fake_change", {}, "f-1");
		expect(result).toEqual({
			status: "error",
			code: "internal",
			speak: NOT_COMPLETED,
		});
		expect(await call.tool("fake_change", {}, "f-1")).toEqual(result);
		expect((await storedOf(call))[0]?.status).toBe("error");
	});
});

describe("T3-3: a tool that resolves null or a non-object", () => {
	// Kills: `result.data` read on null (a TypeError in the reduction, the row stuck in_progress).
	test.each([
		["null", null],
		["undefined", undefined],
		["a number", 7],
		["a string", "ok"],
	])(
		"a tier-3 tool resolving %s still yields the owner task and a completed invocation",
		async (_label, value) => {
			const call = await open(async () => value);
			const result = await call.tool("fake_change", {}, "n-1");
			const rows = await tasksOfCall(call.deps, call.callId);
			expect(rows.map((row) => row.title)).toEqual([
				fallbackTitle("fake_change"),
			]);
			expect(result).toEqual({
				status: "ok",
				code: "owner_task",
				data: { task_id: rows[0]?.id },
				speak: SL2[0],
			});
			expect(await storedOf(call)).toEqual([{ status: "ok", result }]);
			expect(await call.tool("fake_change", {}, "n-1")).toEqual(result);
		},
	);

	// Kills: a non-object result of any other tier stuck in_progress (the registry's own reads of it).
	test.each([
		["null", null],
		["a number", 7],
	])(
		"a tier-0 tool resolving %s is stored as the internal error and replayed as stored",
		async (_label, value) => {
			const call = await open(async () => value);
			const result = await call.tool("plain_read", {}, "p-1");
			expect(result).toEqual({ status: "error", code: "internal" });
			expect(await storedOf(call)).toEqual([{ status: "error", result }]);
			expect(await call.tool("plain_read", {}, "p-1")).toEqual(result);
		},
	);
});
