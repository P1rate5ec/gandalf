import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	followUpOutbox,
	followUpQueue,
	followUpSwitches,
} from "../../../src/db/schema.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import {
	consoleOptOut,
	openComplaint,
} from "../../../src/services/follow_ups/owner_consent.js";
import { previewFollowUps } from "../../../src/services/follow_ups/preview.js";
import { runFollowUps } from "../../../src/services/follow_ups/run.js";
import { auditRows } from "../services/support.js";
import { addVisit } from "./records.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	DAY,
	HOUR,
	MINUTE,
	must,
	on,
	outbox,
	ownerTasks,
	queue,
	type World,
} from "./support.js";

/*
 * The runner on one trigger (3's review request): facts in the database, a candidate, the
 * engine's decision, a queue row, a lease, a simulated delivery. Everything the engine
 * refuses is refused here with its own reason.
 */

const REVIEW = "review_after_completion";
let w: World;
afterEach(async () => {
	await w?.close();
});

async function reviewWorld(): Promise<World> {
	const world = await createWorld({
		review_wait_minutes: 60,
		review_link: "https://reviews.example/leave",
	});
	await approved(world, REVIEW);
	return world;
}

async function dueJob(
	world: World,
): Promise<{ contact: { id: string; phone: string }; job: string }> {
	const contact = await contactWith(world);
	const job = await completedJob(world, contact.id);
	world.advance(2 * HOUR);
	return { contact, job };
}

describe("off means off", () => {
	test("with every switch off nothing is queued, sent or written", async () => {
		w = await reviewWorld();
		await dueJob(w);
		const before = (await w.deps.db.select().from(auditEvents)).length;
		const report = await w.run();
		expect(report.totals.sent).toBe(0);
		expect(await queue(w)).toEqual([]);
		expect(await outbox(w)).toEqual([]);
		expect(await auditRows(w.deps.db, "follow_up_run")).toEqual([]);
		expect(await w.deps.db.select().from(auditEvents)).toHaveLength(before);
	});

	test("an unreadable switch table is every switch off, and is said", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await w.deps.db.execute(
			sql`alter table follow_up_switches rename to follow_up_switches_gone`,
		);
		const report = await w.run();
		expect(report.switches_readable).toBe(false);
		expect(report.totals.sent).toBe(0);
		expect(await queue(w)).toEqual([]);
	});

	test("a switch turned off after queueing stops the row at claim time", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await on(w, 3);
		await runFollowUps(w.deps, { now: w.now(), max_claims: 0 });
		expect((await queue(w)).map((r) => r.state)).toEqual(["queued"]);
		await w.deps.db.update(followUpSwitches).set({ enabled: false });
		await w.run();
		const [row] = await queue(w);
		expect([row?.state, row?.closedReason]).toEqual(["skipped", "switch_off"]);
		expect(await outbox(w)).toEqual([]);
		expect(contact.id).toBeTruthy();
		const runs = await auditRows(w.deps.db, "follow_up_run");
		expect(runs.map((r) => r.data)).toMatchObject([
			{ queued: 1, skipped: 0 },
			{ queued: 0, skipped: 1 },
		]);
	});
});

// F-02, Task 2: with a clock a pass runs every minute, and the audit table cannot be trimmed.
describe("a pass's own record", () => {
	test("a pass that did something is on record once; the empty passes around it are not", async () => {
		w = await reviewWorld();
		await w.run();
		await dueJob(w);
		await on(w, 3);
		await w.run();
		for (let i = 0; i < 5; i++) await w.run(); // empty
		const runs = await auditRows(w.deps.db, "follow_up_run");
		expect(runs).toHaveLength(1);
		expect(runs[0]?.data).toMatchObject({
			queued: 1,
			sent: 1,
			tasks: 0,
			simulated: true,
		});
	});

	// Catches a rule that looks at `queued` and `sent` only: a put-off row is something done.
	test("a pass that only put a row off is on record", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await runFollowUps(w.deps, { now: w.now(), max_claims: 0 });
		await w.deps.db.execute(
			sql`delete from follow_up_settings where key = 'review_wait_minutes'`,
		);
		await w.run();
		const runs = await auditRows(w.deps.db, "follow_up_run");
		expect(runs).toHaveLength(2);
		expect(runs[1]?.data).toMatchObject({ queued: 0, rescheduled: 1 });
	});

	// Catches a rule that forgets the owner's tasks, and one that counts them on every later pass.
	test("a pass that only raised a sequence's task is on record once, with how many", async () => {
		w = await createWorld({ cancellation_task_wait_minutes: 60 });
		const contact = await contactWith(w);
		await addVisit(w, contact.id, new Date(w.now().getTime() + DAY), {
			status: "cancelled",
		});
		await on(w, 14);
		w.advance(61 * MINUTE);
		for (let i = 0; i < 3; i++) await w.run();
		expect(await ownerTasks(w)).toHaveLength(1);
		const runs = await auditRows(w.deps.db, "follow_up_run");
		expect(runs.map((r) => r.data)).toMatchObject([
			{ queued: 0, sent: 0, tasks: 1, simulated: true },
		]);
	});

	// A hold is met again on every pass: 1,440 a day if it counted as something done.
	test("a hold that stays leaves no record of its own a minute", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await recordInboundMessage(w.deps, {
			channel: "sms",
			provider: "simulated",
			provider_message_id: "m-hold",
			from: contact.phone,
			body: "can you stop by friday?",
		});
		await on(w, 3);
		for (let i = 0; i < 4; i++) {
			await w.run();
			w.advance(MINUTE);
		}
		expect(await ownerTasks(w)).toHaveLength(1);
		expect(await auditRows(w.deps.db, "follow_up_run")).toEqual([]);
	});

	test("unreadable switches leave none", async () => {
		w = await reviewWorld();
		await w.deps.db.execute(
			sql`alter table follow_up_switches rename to follow_up_switches_gone`,
		);
		await w.run();
		expect(await auditRows(w.deps.db, "follow_up_run")).toEqual([]);
	});
});

describe("a due candidate is delivered to the local outbox, once", () => {
	test("one simulated message, to the number on record, naming the business and how to stop", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await on(w, 3);
		const report = await w.run();
		expect(report.totals).toMatchObject({ queued: 1, sent: 1 });
		const [message] = await outbox(w);
		expect(message).toMatchObject({
			toAddress: contact.phone,
			channel: "sms",
			simulated: true,
			triggerId: REVIEW,
		});
		expect(message?.body).toContain("Example Build Co");
		expect(message?.body).toContain("https://reviews.example/leave");
		expect(message?.body).toContain("STOP");
	});

	test("running again, and turning on 9, 20 and 28 as well, sends nothing more", async () => {
		w = await reviewWorld();
		await dueJob(w);
		for (const n of [3, 9, 20, 28]) await on(w, n);
		await w.run();
		await w.run();
		w.advance(3 * DAY);
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
		expect(await queue(w)).toHaveLength(1);
	});

	test("the outbox can hold no delivery that is not labelled simulated", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await w.run();
		await expect(
			w.deps.db.update(followUpOutbox).set({ simulated: false }),
		).rejects.toThrow();
	});

	test("every queued and sent step is audited by id and key, with no number and no text", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await on(w, 3);
		await w.run();
		const rows = await w.deps.db.select().from(auditEvents);
		const actions = rows.map((r) => r.action);
		expect(actions).toContain("follow_up_queued");
		expect(actions).toContain("follow_up_sent_simulated");
		const sent = rows.find((r) => r.action === "follow_up_sent_simulated");
		expect(sent?.data).toMatchObject({
			trigger_id: REVIEW,
			function_number: 3,
			switch_key: "automations.f03_post_visit_review.enabled",
			simulated: true,
		});
		expect(
			(sent?.data as { consent_record_id?: string } | undefined)
				?.consent_record_id,
		).toBeTruthy();
		const all = JSON.stringify(rows);
		expect(all).not.toContain(contact.phone);
		expect(all).not.toContain("Thank you");
		expect(all).not.toContain("reviews.example");
	});
});

describe("the lease", () => {
	test("a worker that died after leasing loses the row when the lease expires; it is sent once", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await runFollowUps(w.deps, { now: w.now(), max_claims: 0 });
		await w.deps.db.update(followUpQueue).set({
			state: "leased",
			leasedUntil: new Date(w.now().getTime() + 5 * MINUTE),
			claims: 1,
		});
		await w.run();
		expect(await outbox(w)).toEqual([]);
		w.advance(6 * MINUTE);
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
	});

	test("a worker that died after the delivery and before marking it does not deliver twice", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await w.run();
		await w.deps.db.update(followUpQueue).set({
			state: "leased",
			sentAt: null,
			leasedUntil: new Date(w.now().getTime() - MINUTE),
		});
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
		expect((await queue(w)).map((r) => r.state)).toEqual(["sent"]);
	});

	test("a row leased too many times is dead and the owner has one task", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await runFollowUps(w.deps, { now: w.now(), max_claims: 0 });
		await w.deps.db.update(followUpQueue).set({ claims: 5 });
		await w.run();
		expect((await queue(w)).map((r) => r.state)).toEqual(["dead"]);
		const tasks = await ownerTasks(w);
		expect(tasks).toHaveLength(1);
		expect(JSON.stringify(tasks)).not.toMatch(/\+1\d{10}/);
	});

	test("two runs at once deliver once", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await Promise.all([w.run(), w.run()]);
		expect(await outbox(w)).toHaveLength(1);
	});

	test("a run claims no more than its bound", async () => {
		w = await reviewWorld();
		for (let i = 0; i < 3; i++)
			await completedJob(w, (await contactWith(w)).id);
		w.advance(2 * HOUR);
		await on(w, 3);
		await runFollowUps(w.deps, { now: w.now(), max_claims: 2 });
		expect(await outbox(w)).toHaveLength(2);
		await w.run();
		expect(await outbox(w)).toHaveLength(3);
	});
});

describe("the engine's refusals reach the dry run with their own reasons", () => {
	async function reason(world: World): Promise<string | null | undefined> {
		const report = await previewFollowUps(world.deps, { now: world.now() });
		return report.entries.find((e) => e.trigger_id === REVIEW)?.reason;
	}

	test("no consent, then no approved template, then a missing setting, then off", async () => {
		w = await createWorld();
		const contact = await contactWith(w, null);
		await completedJob(w, contact.id);
		w.advance(2 * HOUR);
		const before = await previewFollowUps(w.deps, { now: w.now() });
		expect(before.blocked).toContainEqual({
			trigger_id: REVIEW,
			reason: "missing_fact",
			facts: ["setting.review_wait_minutes"],
		});
		w = await reviewWorld();
		const stranger = await contactWith(w, null);
		await completedJob(w, stranger.id);
		w.advance(2 * HOUR);
		expect(await reason(w)).toBe("switch_off");
		await on(w, 3);
		expect(await reason(w)).toBe("no_consent");
	});

	test("an unset daily cap sends nothing (the registry's cap is for the owner to set)", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		await w.deps.db.execute(
			sql`delete from follow_up_settings where key = 'per_trigger_per_day'`,
		);
		expect(await reason(w)).toBe("cap_not_set");
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("a missing link is a missing fact, and an open complaint is a stop", async () => {
		w = await createWorld({ review_wait_minutes: 60 });
		await approved(w, REVIEW);
		const { contact } = await dueJob(w);
		await on(w, 3);
		expect(await reason(w)).toBe("missing_fact");
		await must(openComplaint(w.deps, { contact_id: contact.id }));
		expect(await reason(w)).toBe("stopped");
	});

	test("quiet hours defer; the message goes when they end", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await on(w, 3);
		w.deps.clock.set(new Date("2030-01-08T03:00:00Z")); // 22:00 in Toronto
		const report = await previewFollowUps(w.deps, { now: w.now() });
		expect(report.entries[0]).toMatchObject({
			outcome: "defer",
			reason: "quiet_hours",
			not_before: "2030-01-08T13:00:00.000Z",
		});
		await w.run();
		expect(await outbox(w)).toEqual([]);
		w.deps.clock.set(new Date("2030-01-08T13:01:00Z"));
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
	});

	test("the dry run writes nothing and shows no number and no name", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await on(w, 3);
		const count = async () =>
			(
				await w.deps.db.execute(sql`select (select count(*) from audit_events) as a,
				(select count(*) from follow_up_queue) as q, (select count(*) from follow_up_outbox) as o,
				(select count(*) from tasks) as t`)
			).rows[0];
		const before = await count();
		const report = await previewFollowUps(w.deps, { now: w.now() });
		expect(await count()).toEqual(before);
		expect(report.entries[0]?.outcome).toBe("send");
		expect(JSON.stringify(report)).not.toContain(contact.phone);
		expect(JSON.stringify(report)).not.toContain("Pat");
	});

	test("the cross-function cap holds a second message to the same contact the same day", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await completedJob(w, contact.id);
		w.advance(2 * HOUR);
		await on(w, 3);
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
		w.advance(25 * HOUR);
		await w.run();
		expect(await outbox(w)).toHaveLength(2);
	});
});

describe("STOP", () => {
	const text = (
		world: World,
		from: string,
		body: string,
		id: string = `m-${body}-${world.now().getTime()}`,
	) =>
		recordInboundMessage(world.deps, {
			channel: "sms",
			provider: "simulated",
			provider_message_id: id,
			from,
			body,
		});

	test("a STOP text records the opt-out for good, cancels what is queued, and nothing goes again", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await on(w, 3);
		await runFollowUps(w.deps, { now: w.now(), max_claims: 0 });
		const stop = await text(w, contact.phone, "Stop.");
		expect(stop).toMatchObject({ classification: "stop", cancelled: 1 });
		const review = (await queue(w)).find((r) => r.triggerId === REVIEW);
		expect([review?.state, review?.closedReason]).toEqual([
			"skipped",
			"opted_out",
		]);
		await completedJob(w, contact.id);
		w.advance(30 * HOUR);
		await w.run();
		expect((await outbox(w)).filter((m) => m.triggerId === REVIEW)).toEqual([]);
		const out = await w.deps.db.execute(
			sql`select kind, source, address from message_opt_outs`,
		);
		expect(out.rows).toEqual([
			{ kind: "stop_keyword", source: "inbound", address: contact.phone },
		]);
	});

	test("the same provider message twice is one event; a STOP number written another way still counts", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		const pretty = `${contact.phone.slice(0, 2)} (${contact.phone.slice(2, 5)}) ${contact.phone.slice(5, 8)}-${contact.phone.slice(8)}`;
		await text(w, pretty, "STOP", "same");
		const again = await text(w, pretty, "STOP", "same");
		expect(again.duplicate).toBe(true);
		const out = await w.deps.db.execute(
			sql`select address from message_opt_outs`,
		);
		expect(out.rows).toEqual([{ address: contact.phone }]);
	});

	test("an uncertain STOP holds the contact and raises one owner task, never a send", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await text(w, contact.phone, "can you stop by friday?");
		await on(w, 3);
		await w.run();
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect(await ownerTasks(w)).toHaveLength(1);
	});

	test("a STOP from an address that cannot be read holds nobody silently: the owner is told", async () => {
		w = await reviewWorld();
		await dueJob(w);
		await text(w, "5550100", "STOP");
		await on(w, 3);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect((await ownerTasks(w)).length).toBeGreaterThan(0);
	});

	test("the owner's console opt-out ends everything to that contact", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await must(
			consoleOptOut(w.deps, { contact_id: contact.id, channel: "sms" }),
		);
		await on(w, 3);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("the opt-out table refuses a change, and an inbound path cannot write an owner's kind", async () => {
		w = await reviewWorld();
		const { contact } = await dueJob(w);
		await text(w, contact.phone, "STOP");
		await expect(
			w.deps.db.execute(sql`delete from message_opt_outs`),
		).rejects.toThrow();
		await expect(
			w.deps.db.execute(
				sql`insert into message_opt_outs (address, kind, source, at) values ('+14165550199', 'opt_in', 'inbound', now())`,
			),
		).rejects.toThrow();
	});
});
