import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { auditEvents, messageOptOuts, tasks } from "../../../src/db/schema.js";
import {
	clearHoldMessage,
	getHold,
	stopMessagesTo,
} from "../../../src/services/office/holds.js";
import {
	cancelTask,
	finishTask,
} from "../../../src/services/office/task_acts.js";
import { deleteContactData } from "../../../src/services/retention.js";
import {
	contactWith,
	dueJob,
	on,
	outbox,
	ownerTasks,
	reviewWorld,
	text,
	type World,
} from "../follow_ups/support.js";
import { checksumDatabase } from "../http/support.js";
import { auditRows } from "../services/support.js";
import {
	engineTask,
	heldWorld,
	openHoldTasks,
	seenOf,
	taskRow,
	taskUnderKey,
} from "./tasks_world.js";

/*
 * F-03a, Task 4 (FL-106): a held STOP is settled, not just closed. Done on the engine's hold task
 * comes back on the next pass while the message stands, so the hold has its own page: the message,
 * "It was not a stop" (that one message, an uncertain one) and "Stop messages to them" (an
 * opt-out of the contact's address). When the last standing message of a task is settled, the task
 * and every other open hold task of the same person are done in the same transaction. A definite
 * STOP whose sender cannot be read is shown and cannot be lifted here (Q-66: its own lane, FL-123).
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

const hold = async (task_id: string) => {
	const found = await getHold(w.deps, task_id);
	if (found === undefined) throw new Error("no hold");
	return found;
};
/** The moment of the task as a fresh page shows it. */
const fresh = async (task_id: string) => ({
	task_id,
	seen_ms: seenOf(await taskRow(w.deps, task_id)),
});
const cleared = () =>
	w.deps.db
		.select()
		.from(messageOptOuts)
		.where(eq(messageOptOuts.kind, "owner_cleared_opt_out"));
const passes = async (n: number) => {
	for (let i = 0; i < n; i++) {
		w.advance(60_000);
		await w.run();
	}
};

describe("It was not a stop", () => {
	test("It was not a stop: the hold is lifted, the task is done, the next pass sends and raises nothing", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		const shown = await hold(held.task_id);
		expect(shown).toMatchObject({
			task_id: held.task_id,
			contact_id: held.contact.id,
			contact_name: "Pat Example",
			can_stop: ["sms"],
		});
		expect(shown.seen_ms).toBe(seenOf(await taskRow(w.deps, held.task_id)));
		expect(shown.messages).toMatchObject([
			{
				id: held.message_id,
				body: "can you stop by friday?",
				from: held.contact.phone,
				channel: "sms",
				can_clear: true,
			},
		]);
		expect(
			await clearHoldMessage(w.deps, {
				task_id: held.task_id,
				seen_ms: shown.seen_ms,
				message_id: held.message_id,
			}),
		).toEqual({ ok: true, value: { closed: 1 } });
		expect((await taskRow(w.deps, held.task_id)).status).toBe("done");
		expect(await cleared()).toMatchObject([{ clearsEventId: held.message_id }]);
		const [completed] = await auditRows(w.deps.db, "task_completed");
		expect(completed).toMatchObject({
			actorType: "owner",
			entityId: held.task_id,
		});
		expect(completed?.data).toMatchObject({
			kind: "follow_up",
			reason: "opt_out_uncertain",
		});
		expect(
			JSON.stringify(await w.deps.db.select().from(auditEvents)),
		).not.toContain("friday");
		await w.run();
		await w.run();
		expect(await ownerTasks(w)).toEqual([]);
		expect(await outbox(w)).toHaveLength(1);
	});

	test("two uncertain messages: clearing one closes nothing and the hold stands; clearing the second closes", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		const first = await text(w, contact.phone, "can you stop by friday?");
		w.advance(1000);
		const second = await text(w, contact.phone, "stop by tuesday instead?");
		expect([first.classification, second.classification]).toEqual([
			"stop_uncertain",
			"stop_uncertain",
		]);
		await on(w, 3);
		await w.run();
		w.advance(60_000);
		const [task] = await openHoldTasks(w.deps);
		if (task === undefined) throw new Error("no hold task");
		expect((await hold(task.id)).messages.map((m) => m.id).sort()).toEqual(
			[first.message_id, second.message_id].sort(),
		);
		expect(
			await clearHoldMessage(w.deps, {
				...(await fresh(task.id)),
				message_id: first.message_id,
			}),
		).toEqual({ ok: true, value: { closed: 0 } });
		expect((await taskRow(w.deps, task.id)).status).toBe("open");
		expect((await hold(task.id)).messages.map((m) => m.id)).toEqual([
			second.message_id,
		]);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect(
			await clearHoldMessage(w.deps, {
				...(await fresh(task.id)),
				message_id: second.message_id,
			}),
		).toEqual({ ok: true, value: { closed: 1 } });
		expect((await taskRow(w.deps, task.id)).status).toBe("done");
	});

	test("two functions hold the same person: two tasks, one settlement closes both", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		const other = await engineTask(w.deps, {
			key: `claim:estimate_day_2_5_10:subject:${randomUUID()}:opt_out_uncertain`,
			reason: "opt_out_uncertain",
			title:
				"Follow-up held: a message may be a STOP. Clear it or opt them out",
			contact_id: held.contact.id,
		});
		expect((await openHoldTasks(w.deps)).map((t) => t.id).sort()).toEqual(
			[held.task_id, other].sort(),
		);
		expect(
			await clearHoldMessage(w.deps, {
				...(await fresh(held.task_id)),
				message_id: held.message_id,
			}),
		).toEqual({ ok: true, value: { closed: 2 } });
		expect((await taskRow(w.deps, held.task_id)).status).toBe("done");
		expect((await taskRow(w.deps, other)).status).toBe("done");
		expect(
			(await auditRows(w.deps.db, "task_completed")).map((a) => a.entityId),
		).toEqual(expect.arrayContaining([held.task_id, other]));
		expect(await auditRows(w.deps.db, "task_completed")).toHaveLength(2);
	});

	test("two clicks: one owner_cleared_opt_out; the second says already", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		const form = {
			...(await fresh(held.task_id)),
			message_id: held.message_id,
		};
		expect((await clearHoldMessage(w.deps, form)).ok).toBe(true);
		const before = await checksumDatabase(w.deps);
		expect(await clearHoldMessage(w.deps, form)).toEqual({
			ok: false,
			error: { code: "already", state: "cleared" },
		});
		expect(await checksumDatabase(w.deps)).toEqual(before);
		expect(await cleared()).toHaveLength(1);
	});

	test("a message that is not this task's, a plain message, another person's: not_found, nothing written", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		const plain = await text(w, held.contact.phone, "Thanks, see you then");
		expect(plain.classification).toBe("other");
		const someone = await contactWith(w);
		const theirs = await text(w, someone.phone, "can you stop by monday?");
		expect(theirs.classification).toBe("stop_uncertain");
		const before = await checksumDatabase(w.deps);
		for (const message_id of [
			plain.message_id,
			theirs.message_id,
			randomUUID(),
			"not-a-uuid",
		])
			expect(
				await clearHoldMessage(w.deps, {
					...(await fresh(held.task_id)),
					message_id,
				}),
				message_id,
			).toEqual({ ok: false, error: { code: "not_found" } });
		expect(await checksumDatabase(w.deps)).toEqual(before);
		expect(await cleared()).toEqual([]);
		expect((await taskRow(w.deps, held.task_id)).status).toBe("open");
	});
});

describe("Stop messages to them", () => {
	test("Stop messages to them: nothing goes, the task does not come back in ten passes", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		const done = await stopMessagesTo(w.deps, {
			...(await fresh(held.task_id)),
			channel: "sms",
		});
		expect(done.ok).toBe(true);
		if (done.ok) expect(done.value.closed).toBeGreaterThanOrEqual(1);
		expect((await taskRow(w.deps, held.task_id)).status).toBe("done");
		const outs = await w.deps.db
			.select()
			.from(messageOptOuts)
			.where(eq(messageOptOuts.kind, "owner_console_opt_out"));
		expect(outs).toMatchObject([
			{ address: held.contact.phone, contactId: held.contact.id },
		]);
		await passes(10);
		expect(await outbox(w)).toEqual([]);
		expect(await openHoldTasks(w.deps)).toEqual([]);
	});

	test("a stranger: the message is shown, can_stop is empty", async () => {
		w = await reviewWorld();
		const message = await text(w, "+14165559876", "can you stop by friday?");
		const task_id = await engineTask(w.deps, {
			key: `claim:first_reply_written:subject:${message.message_id}:opt_out_uncertain`,
			reason: "opt_out_uncertain",
			title:
				"Follow-up held: a message may be a STOP. Clear it or opt them out",
		});
		const shown = await hold(task_id);
		expect(shown).toMatchObject({
			contact_id: null,
			contact_name: null,
			can_stop: [],
		});
		expect(shown.messages).toMatchObject([
			{ id: message.message_id, from: "+14165559876", can_clear: true },
		]);
		const before = await checksumDatabase(w.deps);
		const refused = await stopMessagesTo(w.deps, {
			...(await fresh(task_id)),
			channel: "sms",
		});
		expect(refused).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		expect(await checksumDatabase(w.deps)).toEqual(before);
	});
});

describe("unreadable senders", () => {
	test("a definite STOP from an unreadable address: shown, can_clear false, clearing refused, the hold stands", async () => {
		w = await reviewWorld();
		await dueJob(w);
		const stop = await text(w, "5550100", "STOP");
		expect(stop.classification).toBe("stop");
		await on(w, 3);
		await w.run();
		const task_id = await taskUnderKey(
			w.deps,
			`inbound:unreadable:${stop.message_id}`,
		);
		if (task_id === undefined) throw new Error("no unreadable task");
		const shown = await hold(task_id);
		expect(shown.messages).toMatchObject([
			{ id: stop.message_id, can_clear: false },
		]);
		expect(shown.can_stop).toEqual([]);
		const before = await checksumDatabase(w.deps);
		expect(
			await clearHoldMessage(w.deps, {
				...(await fresh(task_id)),
				message_id: stop.message_id,
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(
			await stopMessagesTo(w.deps, {
				...(await fresh(task_id)),
				channel: "sms",
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(await checksumDatabase(w.deps)).toEqual(before);
		expect((await taskRow(w.deps, task_id)).status).toBe("open");
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("an uncertain message from an unreadable address: cleared, its task done, sends go on", async () => {
		w = await reviewWorld();
		await dueJob(w);
		const maybe = await text(w, "5550100", "can you stop by friday?");
		expect(maybe.classification).toBe("stop_uncertain");
		await on(w, 3);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		w.advance(60_000);
		const task_id = await taskUnderKey(
			w.deps,
			`inbound:unreadable:${maybe.message_id}`,
		);
		if (task_id === undefined) throw new Error("no unreadable task");
		expect((await hold(task_id)).messages).toMatchObject([
			{ id: maybe.message_id, can_clear: true },
		]);
		const done = await clearHoldMessage(w.deps, {
			...(await fresh(task_id)),
			message_id: maybe.message_id,
		});
		expect(done.ok).toBe(true);
		expect((await taskRow(w.deps, task_id)).status).toBe("done");
		// Every hold task about that one message is settled with it.
		expect(await openHoldTasks(w.deps)).toEqual([]);
		await passes(2);
		expect(await outbox(w)).toHaveLength(1);
		expect(await openHoldTasks(w.deps)).toEqual([]);
	});
});

describe("what changed meanwhile", () => {
	test("a STOP proper arrived meanwhile: clearing the older message lifts nothing", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		w.advance(1000);
		const stop = await text(w, held.contact.phone, "STOP");
		expect(stop.classification).toBe("stop");
		const done = await clearHoldMessage(w.deps, {
			...(await fresh(held.task_id)),
			message_id: held.message_id,
		});
		expect(done.ok).toBe(false);
		expect(await cleared()).toEqual([]);
		await passes(3);
		expect(await outbox(w)).toEqual([]);
	});

	test("the contact was erased since: no words, no throw, not_found on answers", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		w.advance(1000);
		expect((await deleteContactData(w.deps, held.contact.id, "owner")).ok).toBe(
			true,
		);
		const shown = await getHold(w.deps, held.task_id);
		const said = JSON.stringify(shown ?? null);
		expect(said).not.toContain("friday");
		expect(said).not.toContain(held.contact.phone);
		expect(said).not.toContain("Pat Example");
		const before = await checksumDatabase(w.deps);
		expect(
			await clearHoldMessage(w.deps, {
				...(await fresh(held.task_id)),
				message_id: held.message_id,
			}),
		).toEqual({ ok: false, error: { code: "not_found" } });
		expect(
			await stopMessagesTo(w.deps, {
				...(await fresh(held.task_id)),
				channel: "sms",
			}),
		).toEqual({ ok: false, error: { code: "not_found" } });
		expect(await checksumDatabase(w.deps)).toEqual(before);
	});

	test("changed since it was shown: stale, nothing written", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		const shown = await fresh(held.task_id);
		w.advance(1000);
		await w.deps.db
			.update(tasks)
			.set({ updatedAt: w.now() })
			.where(eq(tasks.id, held.task_id));
		const before = await checksumDatabase(w.deps);
		expect(
			await clearHoldMessage(w.deps, {
				...shown,
				message_id: held.message_id,
			}),
		).toEqual({ ok: false, error: { code: "stale" } });
		expect(await stopMessagesTo(w.deps, { ...shown, channel: "sms" })).toEqual({
			ok: false,
			error: { code: "stale" },
		});
		expect(await checksumDatabase(w.deps)).toEqual(before);
	});

	test("Done and Cancel stay refused on it", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		const before = await checksumDatabase(w.deps);
		for (const act of [finishTask, cancelTask])
			expect(await act(w.deps, await fresh(held.task_id))).toEqual({
				ok: false,
				error: { code: "not_allowed", message: "Settle this first." },
			});
		expect(await checksumDatabase(w.deps)).toEqual(before);
		expect(
			await w.deps.db
				.select()
				.from(tasks)
				.where(and(eq(tasks.id, held.task_id), eq(tasks.status, "open"))),
		).toHaveLength(1);
	});

	test("a task that is no hold has no hold page", async () => {
		const held = await heldWorld("can you stop by friday?");
		w = held.w;
		const plain = await engineTask(w.deps, {
			key: "claim:review_after_completion:subject:s:claim_refused",
			reason: "claim_refused",
			title: "A follow-up was refused: unusable data",
		});
		expect(await getHold(w.deps, plain)).toBeUndefined();
		expect(await getHold(w.deps, randomUUID())).toBeUndefined();
		expect(await getHold(w.deps, "not-a-uuid")).toBeUndefined();
		await w.deps.db
			.update(tasks)
			.set({ status: "done" })
			.where(eq(tasks.id, held.task_id));
		expect(await getHold(w.deps, held.task_id)).toBeUndefined();
	});
});
