import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	followUpOwnerEvents,
	followUpQueue,
	ownerAlerts,
	tasks,
} from "../../../src/db/schema.js";
import { acknowledgeUrgentCall } from "../../../src/services/follow_ups/owner_consent.js";
import {
	closeUrgent,
	getUrgent,
	listUrgent,
} from "../../../src/services/office/urgent_close.js";
import { acknowledgeOwnerAlert } from "../../../src/services/owner/owner_alerts.js";
import { raiseUrgent } from "../../../src/services/urgent.js";
import { createDelivery } from "../delivery/support.js";
import { addCall } from "../follow_ups/records.js";
import {
	approved,
	createWorld,
	MINUTE,
	must,
	on,
	outbox,
} from "../follow_ups/support.js";
import { checksumDatabase } from "../http/support.js";
import {
	auditRows,
	createTestDeps,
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
 * F-03a, Task 3: an emergency is closed on its own page, in one yes. The yes acknowledges every
 * alert still waiting for that call, records the follow-up engine's own acknowledgement once, and
 * closes the urgent task, in one transaction. Several records may stand for one emergency: an
 * urgent task with no alert, a closed task with an alert still waiting, the engine's urgent task
 * under claim:owner_alert:subject:<call id> with no call on its row. An alert always has a task
 * and a call (both NOT NULL).
 */

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
});
afterEach(async () => {
	await deps.close();
});

const alertRow = async (id: string) =>
	(await deps.db.select().from(ownerAlerts).where(eq(ownerAlerts.id, id)))[0];
const eventsFor = (call_id: string) =>
	deps.db
		.select()
		.from(followUpOwnerEvents)
		.where(
			and(
				eq(followUpOwnerEvents.kind, "owner_acknowledged"),
				eq(followUpOwnerEvents.sourceId, call_id),
			),
		);
const byTask = async (task_id: string) => ({
	ref: { kind: "task" as const, id: task_id },
	seen_ms: seenOf(await taskRow(deps, task_id)),
});

describe("one yes", () => {
	test("task, alert and event: all three in one yes; a second yes writes nothing", async () => {
		const { call_id, task_id, alert_id } = await urgentCall(deps, {
			name: "Pat Example",
		});
		const listed = await listUrgent(deps);
		expect(listed).toHaveLength(1);
		const [item] = listed;
		if (item === undefined) throw new Error("not listed");
		expect(item).toMatchObject({
			ref: { kind: "task", id: task_id },
			call_id,
			task_open: true,
			alerts_waiting: 1,
			contact_name: "Pat Example",
		});
		expect(await getUrgent(deps, item.ref)).toMatchObject({ call_id });
		deps.clock.advance(5000);
		expect(await closeUrgent(deps, item)).toEqual({
			ok: true,
			value: { call_id },
		});
		expect(await alertRow(alert_id)).toMatchObject({
			acknowledgedBy: "owner",
			acknowledgedAt: deps.clock.now(),
		});
		expect(await deps.db.select().from(followUpOwnerEvents)).toMatchObject([
			{ kind: "owner_acknowledged", sourceId: call_id },
		]);
		expect((await taskRow(deps, task_id)).status).toBe("done");
		for (const action of [
			"owner_alert_acknowledged",
			"urgent_call_acknowledged",
			"task_completed",
		]) {
			const rows = await auditRows(deps.db, action);
			expect(rows, action).toHaveLength(1);
			expect(rows[0]?.actorType, action).toBe("owner");
		}
		const before = await checksumDatabase(deps);
		expect(await closeUrgent(deps, item)).toEqual({
			ok: false,
			error: { code: "already", state: "closed" },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
		expect(await listUrgent(deps)).toEqual([]);
		expect(await getUrgent(deps, item.ref)).toBeUndefined();
	});

	test("an alert whose task is closed is still urgent and can be closed by the alert", async () => {
		const { call_id, task_id, alert_id } = await urgentCall(deps);
		await deps.db
			.update(tasks)
			.set({ status: "done" })
			.where(eq(tasks.id, task_id));
		const listed = await listUrgent(deps);
		expect(listed).toMatchObject([
			{ ref: { kind: "alert", id: alert_id }, task_open: false, call_id },
		]);
		const [item] = listed;
		if (item === undefined) throw new Error("not listed");
		expect(await closeUrgent(deps, item)).toEqual({
			ok: true,
			value: { call_id },
		});
		expect(await alertRow(alert_id)).toMatchObject({ acknowledgedBy: "owner" });
		expect(await eventsFor(call_id)).toHaveLength(1);
		expect((await taskRow(deps, task_id)).status).toBe("done");
		expect(await listUrgent(deps)).toEqual([]);
	});

	test("an urgent task whose alert was acknowledged elsewhere closes; the first acknowledgement stands", async () => {
		const { task_id, alert_id } = await urgentCall(deps);
		await must(
			acknowledgeOwnerAlert(deps, { alert_id, by: "the owner's phone" }),
		);
		const first = await alertRow(alert_id);
		deps.clock.advance(1000);
		expect((await closeUrgent(deps, await byTask(task_id))).ok).toBe(true);
		expect((await taskRow(deps, task_id)).status).toBe("done");
		expect(await alertRow(alert_id)).toEqual(first);
		expect(await auditRows(deps.db, "owner_alert_acknowledged")).toHaveLength(
			1,
		);
	});

	test("an urgent task of the engine (no call on the row) finds its call by its key and records the event", async () => {
		const { call_id } = await addCallOf(deps);
		const task_id = await engineTask(deps, {
			key: `claim:owner_alert:subject:${call_id}`,
			reason: "owner_alert_skipped",
			title: "Emergency alert was not sent",
			urgent: true,
		});
		expect((await taskRow(deps, task_id)).callId).toBeNull();
		expect(await listUrgent(deps)).toMatchObject([
			{ ref: { kind: "task", id: task_id }, call_id, task_open: true },
		]);
		expect(await closeUrgent(deps, await byTask(task_id))).toEqual({
			ok: true,
			value: { call_id },
		});
		expect(await eventsFor(call_id)).toHaveLength(1);
		expect((await taskRow(deps, task_id)).status).toBe("done");
	});

	test("the engine's second urgent task of the same call is closed by the same yes; another call's is not", async () => {
		const { call_id, task_id } = await urgentCall(deps);
		const engines = await engineTask(deps, {
			key: `claim:owner_alert:subject:${call_id}`,
			reason: "owner_alert_skipped",
			title: "Emergency alert was not sent",
			urgent: true,
		});
		const other = await urgentCall(deps);
		expect((await closeUrgent(deps, await byTask(task_id))).ok).toBe(true);
		expect((await taskRow(deps, engines)).status).toBe("done");
		expect((await taskRow(deps, other.task_id)).status).toBe("open");
		expect(await eventsFor(other.call_id)).toEqual([]);
	});

	test("a key that names no call, or is no uuid: the task closes, no event, no throw", async () => {
		for (const key of [
			`claim:owner_alert:subject:${randomUUID()}`,
			"claim:owner_alert:subject:not-a-uuid",
			`claim:owner_alert:row:${randomUUID()}`,
		]) {
			const task_id = await engineTask(deps, {
				key,
				reason: "owner_alert_skipped",
				title: "Emergency alert was not sent",
				urgent: true,
			});
			const done = await closeUrgent(deps, await byTask(task_id));
			expect(done, key).toEqual({ ok: true, value: { call_id: null } });
			expect((await taskRow(deps, task_id)).status, key).toBe("done");
		}
		expect(await deps.db.select().from(followUpOwnerEvents)).toEqual([]);
	});

	test("the call was acknowledged on /follow-ups before: no second event", async () => {
		const { call_id, task_id } = await urgentCall(deps);
		await must(acknowledgeUrgentCall(deps, { call_id }));
		expect((await closeUrgent(deps, await byTask(task_id))).ok).toBe(true);
		expect(await eventsFor(call_id)).toHaveLength(1);
		expect(await auditRows(deps.db, "urgent_call_acknowledged")).toHaveLength(
			1,
		);
	});
});

describe("refusals write nothing", () => {
	test("stale (a second report changed the task): refused, and nothing is acknowledged", async () => {
		const { call_id, task_id, alert_id } = await urgentCall(deps);
		const shown = await byTask(task_id);
		deps.clock.advance(1000);
		await raiseUrgent(deps, call_id, { body: "Now the lights are out too." });
		const before = await checksumDatabase(deps);
		expect(await closeUrgent(deps, shown)).toEqual({
			ok: false,
			error: { code: "stale" },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
		expect((await alertRow(alert_id))?.acknowledgedAt).toBeNull();
		expect(await eventsFor(call_id)).toEqual([]);
		expect((await taskRow(deps, task_id)).status).toBe("open");
	});

	test("a task that is not urgent is not closed here", async () => {
		const { call_id } = await addCallOf(deps);
		const [made] = await deps.db
			.insert(tasks)
			.values({
				kind: "callback",
				title: "Ring back",
				callId: call_id,
				createdAt: deps.clock.now(),
				updatedAt: deps.clock.now(),
			})
			.returning({ id: tasks.id });
		const task_id = made?.id ?? "";
		const before = await checksumDatabase(deps);
		expect(
			await getUrgent(deps, { kind: "task", id: task_id }),
		).toBeUndefined();
		expect(await closeUrgent(deps, await byTask(task_id))).toEqual({
			ok: false,
			error: { code: "not_found" },
		});
		for (const ref of [
			{ kind: "task" as const, id: "x" },
			{ kind: "alert" as const, id: randomUUID() },
			{ kind: "alert" as const, id: task_id },
		])
			expect(
				await closeUrgent(deps, { ref, seen_ms: deps.clock.now().getTime() }),
			).toEqual({ ok: false, error: { code: "not_found" } });
		expect(await checksumDatabase(deps)).toEqual(before);
		expect((await taskRow(deps, task_id)).status).toBe("open");
	});

	test("a failure part way leaves nothing: the insert of the event throws", async () => {
		const { call_id, task_id, alert_id } = await urgentCall(deps);
		await deps.db.execute(
			sql.raw(`create function f03a_refuse() returns trigger language plpgsql as $$
begin raise exception 'refused for the test'; end $$`),
		);
		await deps.db.execute(
			sql.raw(`create trigger f03a_refuse before insert on follow_up_owner_events
for each row execute function f03a_refuse()`),
		);
		// Control: the refusal is real.
		await expect(
			deps.db.insert(followUpOwnerEvents).values({
				kind: "owner_acknowledged",
				sourceId: call_id,
				at: deps.clock.now(),
				recordedBy: "owner",
			}),
		).rejects.toThrow();
		const shown = await byTask(task_id);
		const before = await checksumDatabase(deps);
		await closeUrgent(deps, shown).catch(() => undefined);
		expect(await checksumDatabase(deps)).toEqual(before);
		expect((await taskRow(deps, task_id)).status).toBe("open");
		expect((await alertRow(alert_id))?.acknowledgedAt).toBeNull();
		expect(await eventsFor(call_id)).toEqual([]);
	});
});

describe("what the yes stops", () => {
	test("the delivery's chase and the engine's alert both stop", async () => {
		// The delivery worker's chase (tests/integration/delivery/alerts.test.ts).
		const d = await createDelivery();
		try {
			const { call_id } = await addCallOf(d.deps);
			const { task_id } = await raiseUrgent(d.deps, call_id, {
				body: "Water through the ceiling.",
			});
			await d.pass();
			expect(d.sender.sent).toHaveLength(1);
			const shown = {
				ref: { kind: "task" as const, id: task_id },
				seen_ms: seenOf(await taskRow(d.deps, task_id)),
			};
			expect((await closeUrgent(d.deps, shown)).ok).toBe(true);
			d.w.advance(30 * MINUTE);
			await d.pass();
			expect(d.sender.sent).toHaveLength(1);
		} finally {
			await d.close();
		}

		// The follow-up engine's alert (function 10): attempt 2 is not queued.
		const w = await createWorld({
			owner_alert_addresses: ["+14165552001", "+14165552002"],
			owner_alert_interval_minutes: 10,
		});
		try {
			await approved(w, "owner_alert");
			const call_id = await addCall(w, { urgent: true, endedAt: null });
			await on(w, 10);
			await w.run();
			await w.run();
			expect(await outbox(w)).toHaveLength(1);
			w.advance(MINUTE);
			const { task_id } = await raiseUrgent(w.deps, call_id, {
				body: "Water through the ceiling.",
			});
			const shown = {
				ref: { kind: "task" as const, id: task_id },
				seen_ms: seenOf(await taskRow(w.deps, task_id)),
			};
			expect((await closeUrgent(w.deps, shown)).ok).toBe(true);
			const queued = async () =>
				(
					await w.deps.db
						.select()
						.from(followUpQueue)
						.where(eq(followUpQueue.triggerId, "owner_alert"))
				).length;
			const rows = await queued();
			for (let i = 0; i < 3; i++) {
				w.advance(11 * MINUTE);
				await w.run();
			}
			expect(await outbox(w)).toHaveLength(1);
			expect(await queued()).toBe(rows);
		} finally {
			await w.close();
		}
	});
});
