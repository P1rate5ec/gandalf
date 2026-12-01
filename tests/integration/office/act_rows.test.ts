import { eq } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { followUpTaskKeys, leads, tasks } from "../../../src/db/schema.js";
import {
	listLeadRows,
	listTaskRows,
} from "../../../src/services/inspection.js";
import { upsertTaskForCall } from "../../../src/services/tasks.js";
import { HOUR, type World } from "../follow_ups/support.js";
import { heldWorld } from "./tasks_world.js";

/*
 * F-03a, Task 1: the rows a form is made from say when they last changed (the form carries it
 * back), when a task is due, and why the engine holds one. follow_up_task_keys.task_id is not
 * unique (its key is dedupe_key), so the join must never make two rows of one task.
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

test("a task row says when it last changed, when it is due and why the engine holds", async () => {
	const held = await heldWorld("can you stop by friday?");
	w = held.w;
	w.advance(1000);
	const due = new Date(w.now().getTime() + 24 * HOUR);
	await upsertTaskForCall(w.deps, null, {
		kind: "callback",
		title: "Ring back about the deck",
		due_at: due,
	});
	// A second key naming the same task (another trigger holding the same person).
	await w.deps.db.insert(followUpTaskKeys).values({
		dedupeKey: `claim:estimate_day_2_5_10:subject:x:opt_out_uncertain`,
		taskId: held.task_id,
		reason: "opt_out_uncertain",
		detail: "opt_out_uncertain",
		updatedAt: w.now(),
	});
	const rows = await listTaskRows(w.deps);
	expect(rows).toHaveLength(2); // the join never doubles a row
	expect(rows.find((r) => r.kind === "follow_up")).toMatchObject({
		id: held.task_id,
		hold_reason: "opt_out_uncertain",
		due_at: null,
	});
	expect(rows.find((r) => r.kind === "callback")).toMatchObject({
		hold_reason: null,
		due_at: due,
		updated_at: w.now(),
	});
});

test("a value read twice through the reader is the same moment", async () => {
	const held = await heldWorld("can you stop by friday?");
	w = held.w;
	// Written by the database's own clock: microseconds a JavaScript Date cannot hold.
	const [made] = await w.deps.db
		.insert(tasks)
		.values({ kind: "callback", title: "Database clock" })
		.returning({ id: tasks.id });
	const first = (await listTaskRows(w.deps)).find((r) => r.id === made?.id);
	const second = (await listTaskRows(w.deps)).find((r) => r.id === made?.id);
	expect(first?.updated_at).toBeInstanceOf(Date);
	expect(first?.updated_at.getTime()).toBe(second?.updated_at.getTime());
	expect(Number.isFinite(first?.updated_at.getTime())).toBe(true);
});

test("a lead row says when it last changed", async () => {
	const held = await heldWorld("can you stop by friday?");
	w = held.w;
	w.advance(1000);
	const [lead] = await w.deps.db
		.insert(leads)
		.values({
			kind: "construction",
			contactId: held.contact.id,
			createdAt: w.now(),
			updatedAt: w.now(),
		})
		.returning({ id: leads.id });
	w.advance(1000);
	await w.deps.db
		.update(leads)
		.set({ status: "contacted", updatedAt: w.now() })
		.where(eq(leads.id, lead?.id ?? ""));
	const first = (await listLeadRows(w.deps)).find((r) => r.id === lead?.id);
	const second = (await listLeadRows(w.deps)).find((r) => r.id === lead?.id);
	expect(first).toMatchObject({ status: "contacted", updated_at: w.now() });
	expect(first?.updated_at.getTime()).toBe(second?.updated_at.getTime());
});
