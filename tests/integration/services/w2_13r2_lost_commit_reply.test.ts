// OP-19 (the database lane's review, DR-2): a live write whose transaction really COMMITTED but
// whose reply was lost is reported to the call path as an outage, so the call is ALSO spooled.
// After replay it is stored exactly once: the turn, the caller's details, the callback task and
// the urgent task. Simulated at the service level (w2_13r2_support.ts LostCommitReply): the
// write commits, then the call path sees a database-unavailable error for it and the outage
// stays on until the call ends. Replay's merge by content is expected to give this already:
// these are regression pins, each checking that its write did commit before the "outage".
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { contacts, tasks } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	CALLER,
	collect,
	type Harness,
	openSession,
	tools,
} from "../../unit/receptionist/support.js";
import { EMERGENCY } from "../../unit/receptionist/w2_13b_never_unscreened_support.js";
import {
	callByProviderId,
	expectEachTurnOnce,
	expectUrgentOnce,
	FileMirror,
	spoolDir,
	tasksOfCall,
} from "./w2_13r_support.js";
import { LostCommitReply, speak } from "./w2_13r2_support.js";

let h: Harness | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	tmp?.remove();
	tmp = undefined;
});

/** The spooled call, replayed twice (a second run must change nothing). */
async function replayTwice(x: Harness): Promise<string> {
	x.outage.goUp();
	expect(x.spool.records.length, "the call was also spooled").toBeGreaterThan(
		0,
	);
	tmp = spoolDir("w2-13r2-op19-");
	const mirror = new FileMirror(x, tmp.dir);
	await mirror.sync();
	for (let run = 0; run < 2; run++) {
		const report = await replaySpool(mirror.spool, x.services);
		expect(report.failed).toEqual([]);
	}
	return (await callByProviderId(x.db, "call-1")).id;
}

/** The fallback's two answers after the "outage": a name, then yes to the caller ID. */
async function giveNameAndNumber(x: Harness): Promise<void> {
	await speak(x, "my name is Zorbo Testcaller");
	await speak(x, "yes");
	await x.session.end("caller_hangup");
}

async function titlesOf(x: Harness, call_id: string): Promise<string[]> {
	return (await tasksOfCall(x.db, call_id)).map((t) => t.title).sort();
}

describe("OP-19 (DR-2): a committed write reported as an outage is stored once after replay", () => {
	test("OP-19a regression pin: a caller turn whose COMMIT reply was lost is stored exactly once", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say("Thanks, tell me more.") }],
		});
		const lost = new LostCommitReply(h);
		await collect(h.session.greet());
		await speak(h, "my roof leaks in the back");
		lost.arm("call_turns");
		await speak(h, "it started last night after the storm");
		expect(lost.fired, "the turn's transaction committed").toContain(
			"call_turns",
		);
		await giveNameAndNumber(h);
		const call_id = await replayTwice(h);
		await expectEachTurnOnce(h.db, call_id, h.spool.records);
	});

	test("OP-19b regression pin: an emergency whose urgent task COMMITTED before the lost reply raises one urgent task and flag, and the turn once", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say("Thanks.") }, { events: say("Thanks.") }],
		});
		const lost = new LostCommitReply(h);
		await collect(h.session.greet());
		lost.arm("tasks");
		await speak(h, EMERGENCY);
		expect(lost.fired, "the urgent task's transaction committed").toContain(
			"tasks",
		);
		await giveNameAndNumber(h);
		const call_id = await replayTwice(h);
		await expectUrgentOnce(h.db, call_id);
		await expectEachTurnOnce(h.db, call_id, h.spool.records);
	});

	test("OP-19c regression pin: a callback request whose task COMMITTED before the lost reply is one task; replay adds at most its own recovery task", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [
				tools({
					id: "t1",
					name: "request_callback",
					args: { reason: "Fix the porch light" },
				}),
				{ events: say("Someone will call you.") },
			],
		});
		const lost = new LostCommitReply(h);
		await collect(h.session.greet());
		lost.arm("tasks");
		await speak(h, "please have someone call me back about the porch light");
		expect(lost.fired, "the callback task's transaction committed").toContain(
			"tasks",
		);
		await giveNameAndNumber(h);
		const call_id = await replayTwice(h);
		const titles = await titlesOf(h, call_id);
		expect(titles.filter((t) => t === "Callback requested")).toHaveLength(1);
		expect(
			titles.filter((t) => t === "Callback (recovered from outage)").length,
		).toBeLessThanOrEqual(1);
		await expectEachTurnOnce(h.db, call_id, h.spool.records);
	});

	test("OP-19d regression pin: caller details whose COMMIT reply was lost (the fallback's save) are one contact, the name and number once", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ error: "unavailable" }, { error: "unavailable" }],
		});
		const lost = new LostCommitReply(h);
		await collect(h.session.greet());
		await speak(h, "I need a roofer");
		await speak(h, "my name is Zorbo Testcaller");
		lost.arm("contacts");
		await speak(h, "yes");
		expect(lost.fired, "the details' transaction committed").toContain(
			"contacts",
		);
		await h.session.end("caller_hangup");
		const call_id = await replayTwice(h);
		const people = await h.db.select().from(contacts);
		expect(people.filter((c) => c.phoneE164 === CALLER)).toHaveLength(1);
		expect(
			people.filter((c) => c.fullName === "Zorbo Testcaller"),
		).toHaveLength(1);
		const callbacks = (
			await h.db.select().from(tasks).where(eq(tasks.callId, call_id))
		).filter((t) => t.kind === "callback");
		expect(new Set(callbacks.map((t) => t.title)).size).toBe(callbacks.length);
		await expectEachTurnOnce(h.db, call_id, h.spool.records);
	});
});
