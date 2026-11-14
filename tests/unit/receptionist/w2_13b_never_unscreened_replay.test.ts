// Task 13b fix round 1, replay pins (src/services/spool_replay.ts, Part I block):
// - pin (3): replay raises no second urgent task when the live path already marked the call
//   urgent (the `!call.urgent` guard);
// - pin (4): replay honours `emergency.notify_task` as the live path does: with it off, the
//   call is flagged urgent and no urgent task is raised, live or replayed.
import { afterEach, describe, expect, test } from "vitest";
import { tasks } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { collect, type Harness, openSession, said } from "./support.js";
import {
	callUrgent,
	EMERGENCY,
	emergencyAudits,
	expectUrgentInDatabase,
	normalStart,
	SPOOL_TAIL,
	scriptAt,
	spooledUrgent,
	urgentTasks,
} from "./w2_13b_never_unscreened_support.js";

const NO_TASK = { emergency: { notify_task: false } };

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

async function callbackTasks(harness: Harness) {
	const callId = harness.session.callId;
	return (await harness.db.select().from(tasks)).filter(
		(t) => t.callId === callId && t.kind === "callback",
	);
}

/** Greeting with the database up, then an outage: the call is in spool mode. */
async function spooledCall(config: unknown = {}): Promise<Harness> {
	const harness = await openSession({ config });
	await collect(harness.session.greet());
	harness.outage.goDown();
	expect(said(await speak(harness, "hello"))).toEqual(SPOOL_TAIL);
	return harness;
}

describe("pin (3): replay keeps the live path's urgent task (Task 13b Part I)", () => {
	test("an emergency recorded live, then an outage: replay imports the call and raises no second urgent task and keeps the live one", async () => {
		const { h: harness } = await normalStart();
		h = harness;
		scriptAt(h, said(await speak(h, EMERGENCY)));
		await expectUrgentInDatabase(h);
		const [live] = await urgentTasks(h);
		expect(live?.body).toMatch(/^Emergency language detected: /);
		h.outage.goDown();
		expect(said(await speak(h, "hello"))).toEqual(SPOOL_TAIL);
		await h.session.end("caller_hangup");
		expect(spooledUrgent(h)).toBe(true);
		h.outage.goUp();
		expect((await replaySpool(h.spool, h.services)).imported).toBe(1);
		// The path ran: replay raised its callback task on this call.
		expect(await callbackTasks(h)).toHaveLength(1);
		// One urgent task, and it is the live one: same row, its own body (an upsert by kind
		// alone would also leave one row, so the body is what tells the guard ran).
		const after = await urgentTasks(h);
		expect(after).toHaveLength(1);
		expect(after[0]?.id).toBe(live?.id);
		expect(after[0]?.body).toBe(live?.body);
		expect(await callUrgent(h)).toBe(true);
	});
});

describe("pin (4): replay honours notify_task as the live path does (Task 13b Part I)", () => {
	test("live, notify_task off: the call is flagged urgent and no urgent task is raised", async () => {
		const { h: harness } = await normalStart({ config: NO_TASK });
		h = harness;
		scriptAt(h, said(await speak(h, EMERGENCY)));
		expect(await emergencyAudits(h)).toBe(1);
		expect(await callUrgent(h)).toBe(true);
		expect(await urgentTasks(h)).toEqual([]);
	});

	test("replayed, notify_task off: the call is flagged urgent and no urgent task is raised", async () => {
		h = await spooledCall(NO_TASK);
		scriptAt(h, said(await speak(h, EMERGENCY)));
		await h.session.end("caller_hangup");
		expect(spooledUrgent(h)).toBe(true);
		h.outage.goUp();
		expect((await replaySpool(h.spool, h.services)).imported).toBe(1);
		expect(await callbackTasks(h)).toHaveLength(1);
		expect(await callUrgent(h)).toBe(true);
		expect(await urgentTasks(h)).toEqual([]);
	});

	test("control: replayed, notify_task on (the default): the urgent task is raised", async () => {
		h = await spooledCall();
		scriptAt(h, said(await speak(h, EMERGENCY)));
		await h.session.end("caller_hangup");
		h.outage.goUp();
		expect((await replaySpool(h.spool, h.services)).imported).toBe(1);
		expect(await callUrgent(h)).toBe(true);
		expect(await urgentTasks(h)).toHaveLength(1);
	});
});
