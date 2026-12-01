import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { auditEvents, tasks } from "../../../src/db/schema.js";
import { listTaskRows } from "../../../src/services/inspection.js";
import { endOfDay } from "../../../src/services/office/days.js";
import {
	addTask,
	cancelTask,
	finishTask,
	HOLD_REASONS,
} from "../../../src/services/office/task_acts.js";
import { upsertTaskForCall } from "../../../src/services/tasks.js";
import { checksumDatabase } from "../http/support.js";
import {
	auditRows,
	createTestDeps,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";
import { CONFIG } from "./support.js";
import {
	addCallOf,
	engineTask,
	seenOf,
	taskRow,
	urgentCall,
} from "./tasks_world.js";

/*
 * F-03a, Task 2: Done, Cancel and Add a task, from the owner's page. The status is asked before
 * the moment, so a second click says what it already is; a form older than the row is stale; an
 * urgent task and a held STOP are not closed here; a refusal writes nothing.
 */

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
});
afterEach(async () => {
	await deps.close();
});

const acts = { finishTask, cancelTask } as const;

/** A task of a call, as the kernel makes one. */
async function task(over: { status?: "open" | "in_progress" } = {}) {
	const { call_id } = await addCallOf(deps);
	const { task_id } = await upsertTaskForCall(deps, call_id, {
		kind: "callback",
		title: "Ring back about the deck",
	});
	if (over.status === "in_progress")
		await deps.db
			.update(tasks)
			.set({ status: "in_progress" })
			.where(eq(tasks.id, task_id));
	return taskRow(deps, task_id);
}
const seen = (t: { id: string; updatedAt: Date }) => ({
	task_id: t.id,
	seen_ms: seenOf(t),
});
const row = (id: string) => taskRow(deps, id);

test("the reasons settled elsewhere are the two holds", () => {
	expect([...HOLD_REASONS].sort()).toEqual([
		"opt_out_unattributed",
		"opt_out_uncertain",
	]);
});

describe("Done and Cancel", () => {
	test.each([
		["finishTask", "done", "task_completed"],
		["cancelTask", "cancelled", "task_cancelled"],
	] as const)(
		"%s from open and from in progress; twice writes once",
		async (name, state, action) => {
			for (const status of ["open", "in_progress"] as const) {
				const t = await task({ status });
				expect(await acts[name](deps, seen(t))).toEqual({
					ok: true,
					value: { task_id: t.id },
				});
				expect((await row(t.id)).status).toBe(state);
				const before = await checksumDatabase(deps);
				// Not "stale": the status is asked first.
				expect(await acts[name](deps, seen(t))).toEqual({
					ok: false,
					error: { code: "already", state },
				});
				expect(await checksumDatabase(deps)).toEqual(before);
			}
			const audits = await auditRows(deps.db, action);
			expect(audits).toHaveLength(2);
			for (const audit of audits)
				expect(audit).toMatchObject({ actorType: "owner", entityType: "task" });
		},
	);

	test("Cancel after Done says already done, Done after Cancel says already cancelled", async () => {
		const a = await task();
		expect((await finishTask(deps, seen(a))).ok).toBe(true);
		let before = await checksumDatabase(deps);
		expect(await cancelTask(deps, seen(a))).toEqual({
			ok: false,
			error: { code: "already", state: "done" },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
		const b = await task();
		expect((await cancelTask(deps, seen(b))).ok).toBe(true);
		before = await checksumDatabase(deps);
		expect(await finishTask(deps, seen(b))).toEqual({
			ok: false,
			error: { code: "already", state: "cancelled" },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
		expect(await auditRows(deps.db, "task_completed")).toHaveLength(1);
		expect(await auditRows(deps.db, "task_cancelled")).toHaveLength(1);
	});

	test("changed since it was shown: stale, and the row is as it was", async () => {
		const t = await task();
		deps.clock.advance(1000);
		await upsertTaskForCall(deps, t.callId, {
			kind: "callback",
			title: "Newer",
		});
		const changed = await row(t.id);
		expect(changed.title).toBe("Newer");
		const before = await checksumDatabase(deps);
		for (const act of [finishTask, cancelTask])
			expect(await act(deps, seen(t))).toEqual({
				ok: false,
				error: { code: "stale" },
			});
		expect(await row(t.id)).toEqual(changed);
		expect((await row(t.id)).status).toBe("open");
		expect(await checksumDatabase(deps)).toEqual(before);
	});

	test("a task whose moment the database's clock wrote is acted on with the moment the list showed", async () => {
		// default now(): microseconds; the form can carry only milliseconds.
		const [made] = await deps.db
			.insert(tasks)
			.values({ kind: "callback", title: "Database clock" })
			.returning({ id: tasks.id });
		const shown = (await listTaskRows(deps)).find((r) => r.id === made?.id);
		expect(shown).toBeDefined();
		expect(
			await finishTask(deps, {
				task_id: made?.id ?? "",
				seen_ms: shown?.updated_at.getTime() ?? 0,
			}),
		).toEqual({ ok: true, value: { task_id: made?.id } });
	});

	test("an urgent task and a hold are refused by both acts", async () => {
		const urgent = await urgentCall(deps);
		const holds = [
			await engineTask(deps, {
				key: "claim:review_after_completion:subject:s1:opt_out_uncertain",
				reason: "opt_out_uncertain",
			}),
			await engineTask(deps, {
				key: `claim:unattributed:event:${randomUUID()}`,
				reason: "opt_out_unattributed",
			}),
		];
		const before = await checksumDatabase(deps);
		for (const act of [finishTask, cancelTask]) {
			const u = await row(urgent.task_id);
			expect(await act(deps, seen(u))).toEqual({
				ok: false,
				error: {
					code: "not_allowed",
					message: "Close an urgent item on its own page.",
				},
			});
			for (const id of holds)
				expect(await act(deps, seen(await row(id)))).toEqual({
					ok: false,
					error: { code: "not_allowed", message: "Settle this first." },
				});
		}
		expect(await checksumDatabase(deps)).toEqual(before);
		expect(await auditRows(deps.db, "task_completed")).toEqual([]);
		expect(await auditRows(deps.db, "task_cancelled")).toEqual([]);
	});

	test.each([
		"",
		"x",
		"00000000-0000-4000-8000-00000000000g",
		"00000000-0000-4000-8000-0000000000ff",
	])("task id %s: not found", async (id) => {
		await task();
		const before = await checksumDatabase(deps);
		for (const act of [finishTask, cancelTask])
			expect(
				await act(deps, { task_id: id, seen_ms: deps.clock.now().getTime() }),
			).toEqual({ ok: false, error: { code: "not_found" } });
		expect(await checksumDatabase(deps)).toEqual(before);
	});
});

describe("Add a task", () => {
	const form = (over: Partial<Parameters<typeof addTask>[1]> = {}) => ({
		form_id: randomUUID(),
		kind: "callback" as const,
		title: "Ring Pat about the railing",
		body: "Asked about the cedar railing.",
		due_on: "",
		...over,
	});

	test("Add a task: one row, the second click of the same form adds none and says added", async () => {
		for (const kind of ["callback", "follow_up"] as const) {
			const given = form({ kind });
			expect(await addTask(deps, given)).toEqual({
				ok: true,
				value: { task_id: given.form_id },
			});
			const made = await row(given.form_id);
			expect(made).toMatchObject({
				kind,
				status: "open",
				title: given.title,
				body: given.body,
				dueAt: null,
			});
			const before = await checksumDatabase(deps);
			expect(await addTask(deps, given)).toEqual({
				ok: false,
				error: { code: "already", state: "added" },
			});
			expect(await checksumDatabase(deps)).toEqual(before);
		}
		expect(await deps.db.select().from(tasks)).toHaveLength(2);
		const created = await auditRows(deps.db, "task_created");
		expect(created).toHaveLength(2);
		for (const audit of created) expect(audit.actorType).toBe("owner");
	});

	test("Add a task with the id of someone else's task changes nothing of it", async () => {
		const theirs = await task();
		const before = await checksumDatabase(deps);
		expect(
			await addTask(deps, form({ form_id: theirs.id, title: "Overwrite" })),
		).toEqual({ ok: false, error: { code: "already", state: "added" } });
		const after = await row(theirs.id);
		expect([after.title, after.body, after.status, after.updatedAt]).toEqual([
			theirs.title,
			theirs.body,
			theirs.status,
			theirs.updatedAt,
		]);
		expect(await checksumDatabase(deps)).toEqual(before);
	});

	test.each([
		["", "title"],
		["   ", "title"],
		["x".repeat(201), "title"],
		[`Card ${TEST_CARD}`, "card"],
	])("%s is refused", async (title, rule) => {
		const before = await checksumDatabase(deps);
		const given = form({ title });
		const done = await addTask(deps, given);
		expect(done.ok).toBe(false);
		if (rule === "card")
			expect(done).toEqual({
				ok: false,
				error: { code: "not_allowed", message: "Leave out card numbers." },
			});
		else
			expect(done).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(await checksumDatabase(deps)).toEqual(before);
	});

	test("a card number in the body is refused and never stored", async () => {
		const before = await checksumDatabase(deps);
		expect(
			await addTask(deps, form({ body: `Pay with ${TEST_CARD} please` })),
		).toEqual({
			ok: false,
			error: { code: "not_allowed", message: "Leave out card numbers." },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
		const stored = await deps.db.execute(
			sql`select string_agg(t::text, '|') as all from tasks t`,
		);
		expect(JSON.stringify(stored.rows)).not.toContain("4111");
	});

	test("a due day is the end of that day in the business's zone; without a zone it is refused; 2030-02-31 is refused", async () => {
		const given = form({ due_on: "2030-01-10" });
		expect((await addTask(deps, given)).ok).toBe(true);
		const due = endOfDay(deps, "2030-01-10");
		expect(due).toBeInstanceOf(Date);
		expect((await row(given.form_id)).dueAt).toEqual(due);

		const empty = form({ due_on: "" });
		expect((await addTask(deps, empty)).ok).toBe(true);
		expect((await row(empty.form_id)).dueAt).toBeNull();

		for (const bad of ["2030-02-31", "2030-13-01", "tomorrow", "10/01/2030"]) {
			const before = await checksumDatabase(deps);
			expect((await addTask(deps, form({ due_on: bad }))).ok, bad).toBe(false);
			expect(await checksumDatabase(deps)).toEqual(before);
		}

		const noZone = await createTestDeps({});
		try {
			expect(noZone.config.locale.timezone).toBeUndefined();
			const before = await checksumDatabase(noZone);
			expect(await addTask(noZone, form({ due_on: "2030-01-10" }))).toEqual({
				ok: false,
				error: { code: "not_allowed", message: "Set the time zone first." },
			});
			expect(await checksumDatabase(noZone)).toEqual(before);
			// No day, no zone needed.
			expect((await addTask(noZone, form({ due_on: "" }))).ok).toBe(true);
		} finally {
			await noZone.close();
		}
	});

	test("the audit rows hold no word of the title or body", async () => {
		const given = form({
			title: "Secret railing words",
			body: "Private body words",
		});
		await addTask(deps, given);
		const [created] = await auditRows(deps.db, "task_created");
		expect(created).toMatchObject({
			actorType: "owner",
			entityType: "task",
			entityId: given.form_id,
		});
		expect(created?.data).toMatchObject({ kind: "callback" });
		const all = JSON.stringify(await deps.db.select().from(auditEvents));
		expect(all).not.toContain("Secret");
		expect(all).not.toContain("Private");
	});
});
