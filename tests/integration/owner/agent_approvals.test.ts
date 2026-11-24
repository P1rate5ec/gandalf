// The approvals of the owner agent: frozen bytes, one use, fail closed (OW-31, OW-34).
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import { decideOwnerApproval } from "../../../src/services/owner/agent_approval_decision.js";
import {
	claimApproved,
	closeOpenApprovals,
	getApproval,
	proposeApproval,
	sha256Hex,
} from "../../../src/services/owner/agent_approvals.js";
import {
	appendStep,
	createRun,
	listSteps,
	setRunState,
} from "../../../src/services/owner/agent_runs.js";
import {
	adoptSilentTasks,
	createTask,
	getTask,
	listTasks,
	requestStop,
	setTaskState,
} from "../../../src/services/owner/agent_tasks.js";
import {
	auditActions,
	createTestDeps,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
let taskId: string;
let runId: string;
let calls = 0;
const newRun = async (task_id: string) =>
	(
		await createRun(deps, {
			task_id,
			title: "The assistant",
			brief: "b",
			messages: [],
		})
	).run;
beforeEach(async () => {
	deps = await createTestDeps();
	taskId = await createTask(deps, {
		request: "book the Smith visit",
		source: "terminal",
		runner_id: "r1",
	});
	runId = (await newRun(taskId)).id;
});
afterEach(() => deps.close());

const payload = canonicalJson({
	command: "curl https://example.com",
	network: true,
});
const propose = (
	over: Partial<{ action: string; payload_text: string }> = {},
) =>
	proposeApproval(deps, {
		task_id: taskId,
		run_id: runId,
		tool_call_id: `c${++calls}`,
		action: "run_command",
		payload_text: payload,
		summary: "run a command with network",
		...over,
	});
const decide = async (
	id: string,
	answer: "approve" | "decline",
	text = payload,
) =>
	decideOwnerApproval(deps, {
		approval_id: id,
		shown_sha256: sha256Hex(text),
		answer,
		via: "inspection_ui",
	});
const claim = (id: string, over: Record<string, string> = {}) =>
	claimApproved(deps, {
		approval_id: id,
		run_id: runId,
		action: "run_command",
		payload_text: payload,
		...over,
	});

describe("an approval", () => {
	test("runs once, after the owner approved the bytes shown", async () => {
		const p = await propose();
		expect(p.ok).toBe(true);
		if (!p.ok) return;
		const id = p.value.approval_id;
		expect(await claim(id)).toEqual({ ok: false, code: "not_approved" });
		expect((await decide(id, "approve")).ok).toBe(true);
		expect(await claim(id)).toEqual({ ok: true });
		expect(await claim(id)).toEqual({ ok: false, code: "already_used" });
		const row = await getApproval(deps, id);
		expect(row).toMatchObject({
			state: "approved",
			decided_by: "owner",
			decided_via: "inspection_ui",
		});
		expect(await auditActions(deps.db)).toEqual([
			"owner_agent_task_created",
			"owner_approval_proposed",
			"owner_approval_approved",
			"owner_approval_used",
		]);
	});

	test("is for that payload, that action, that run only", async () => {
		const p = await propose();
		if (!p.ok) throw new Error("not proposed");
		const id = p.value.approval_id;
		await decide(id, "approve");
		const other = canonicalJson({
			command: "curl https://evil.test",
			network: true,
		});
		expect(await claim(id, { payload_text: other })).toEqual({
			ok: false,
			code: "mismatch",
		});
		expect(await claim(id, { action: "browser_open" })).toEqual({
			ok: false,
			code: "mismatch",
		});
		const second = await createTask(deps, {
			request: "x",
			source: "terminal",
			runner_id: "r1",
		});
		expect(await claim(id, { run_id: (await newRun(second)).id })).toEqual({
			ok: false,
			code: "mismatch",
		});
		expect(await claim("not-a-uuid")).toEqual({ ok: false, code: "not_found" });
		expect(await claim(id)).toEqual({ ok: true });
	});

	test("a wrong or missing hash from the page approves nothing", async () => {
		const p = await propose();
		if (!p.ok) throw new Error("not proposed");
		const id = p.value.approval_id;
		for (const shown of ["", "0".repeat(64), sha256Hex(`${payload} `)]) {
			const r = await decideOwnerApproval(deps, {
				approval_id: id,
				shown_sha256: shown,
				answer: "approve",
				via: "inspection_ui",
			});
			expect(r).toEqual({ ok: false, error: { code: "hash_mismatch" } });
		}
		expect((await getApproval(deps, id))?.state).toBe("open");
	});

	test.each([
		["payload_text", sql`'{"command":"rm -rf /"}'`],
		["payload_sha256", sql`repeat('a', 64)`],
		["payload_hash", sql`repeat('a', 16)`],
		["action", sql`'browser_open'`],
		["requested_by_id", sql`'agent:someone'`],
		["expires_at", sql`now() + interval '900 days'`],
	])(
		"a row whose %s was changed after the owner saw it never runs",
		async (column, value) => {
			const p = await propose();
			if (!p.ok) throw new Error("not proposed");
			const id = p.value.approval_id;
			await deps.db.execute(
				sql`update owner_agent_approvals set ${sql.identifier(column)} = ${value} where id = ${id}`,
			);
			expect((await decide(id, "approve")).ok).toBe(false);
			// Even when the state is forced to approved.
			await deps.db.execute(
				sql`update owner_agent_approvals set state = 'approved' where id = ${id}`,
			);
			expect((await claim(id)).ok).toBe(false);
		},
	);

	test("expires: after 72 hours it can be neither approved nor used, and a decline still works", async () => {
		const a = await propose();
		const b = await propose({ action: "browser_open" });
		if (!a.ok || !b.ok) throw new Error("not proposed");
		await decide(a.value.approval_id, "approve");
		deps.clock.advance(72 * 3_600_000);
		expect(await claim(a.value.approval_id)).toEqual({
			ok: false,
			code: "expired",
		});
		expect(await decide(b.value.approval_id, "approve")).toEqual({
			ok: false,
			error: { code: "expired" },
		});
	});

	test("declined stays declined, and answering twice is refused", async () => {
		const p = await propose();
		if (!p.ok) throw new Error("not proposed");
		const id = p.value.approval_id;
		expect((await decide(id, "decline")).ok).toBe(true);
		expect(await decide(id, "approve")).toEqual({
			ok: false,
			error: { code: "already_answered" },
		});
		expect((await claim(id)).ok).toBe(false);
	});

	test("a stopped or finished task's approvals are closed and cannot be approved", async () => {
		const p = await propose();
		if (!p.ok) throw new Error("not proposed");
		await closeOpenApprovals(deps, taskId, "task_stopped");
		expect((await decide(p.value.approval_id, "approve")).ok).toBe(false);
		const q = await propose();
		if (!q.ok) throw new Error("not proposed");
		await setRunState(deps, runId, "failed", { error_code: "x" });
		expect(await decide(q.value.approval_id, "approve")).toEqual({
			ok: false,
			error: { code: "run_not_live" },
		});
	});

	test("there is a cap per task, and a payload too large to read is refused", async () => {
		const huge = canonicalJson({ command: "x".repeat(20_000) });
		expect(await propose({ payload_text: huge })).toEqual({
			ok: false,
			error: { code: "payload_too_large" },
		});
		for (let i = 0; i < 20; i++)
			expect((await propose()).ok, String(i)).toBe(true);
		expect(await propose()).toEqual({
			ok: false,
			error: { code: "approval_cap" },
		});
	});
});

describe("the record of a task", () => {
	test("keeps its steps in order and lists newest first", async () => {
		const run = { id: runId, taskId };
		await appendStep(deps, run, { kind: "model", text: "thinking" });
		await appendStep(deps, run, { kind: "tool_result", tool_name: "x" });
		expect((await listSteps(deps, taskId)).map((s) => [s.seq, s.kind])).toEqual(
			[
				[1, "model"],
				[2, "tool_result"],
			],
		);
		deps.clock.advance(1000);
		const other = await createTask(deps, {
			request: "b",
			source: "terminal",
			runner_id: "r1",
		});
		expect((await listTasks(deps, 10)).map((t) => t.id)).toEqual([
			other,
			taskId,
		]);
	});

	test("stores no card number and no token, in the request, a step or the answer", async () => {
		const card = "4111 1111 1111 1111";
		const token = `sk-${"q".repeat(30)}`;
		const id = await createTask(deps, {
			request: `pay with ${card} and ${token}`,
			source: "terminal",
			runner_id: "r1",
		});
		await appendStep(deps, await newRun(id), {
			kind: "tool_result",
			text: card,
			args: { a: [card, token] },
			result: { out: `${token} ${card}` },
		});
		await setTaskState(deps, id, "done", { final_text: `${card} ${token}` });
		const stored = JSON.stringify([
			await getTask(deps, id),
			await listSteps(deps, id),
		]);
		expect(stored).not.toContain("4111");
		expect(stored).not.toContain(token);
	});

	test("a stop request is recorded; a finished task does not change state again", async () => {
		expect(await requestStop(deps, taskId)).toBe(true);
		expect((await getTask(deps, taskId))?.stop_requested_at).not.toBeNull();
		await setTaskState(deps, taskId, "stopped");
		await setTaskState(deps, taskId, "done", { final_text: "late" });
		expect(await getTask(deps, taskId)).toMatchObject({
			state: "stopped",
			final_text: null,
		});
		expect(await requestStop(deps, taskId)).toBe(false);
	});

	test("a silent runner's task is taken over once, with its approvals as they were", async () => {
		const p = await propose();
		if (!p.ok) throw new Error("not proposed");
		await decide(p.value.approval_id, "approve");
		expect(await adoptSilentTasks(deps, "r2")).toEqual([]);
		deps.clock.advance(120_000);
		expect(await adoptSilentTasks(deps, "r2")).toEqual([taskId]);
		expect(await adoptSilentTasks(deps, "r3")).toEqual([]);
		expect(await claim(p.value.approval_id)).toEqual({ ok: true });
	});
});
