// Rebuild of task 13c (D-024, D-053), OP-1 and OP-11. Every turn captured in any spool record
// reaches the stored transcript exactly once:
// - whether or not the call row already has turns (R13B-3: today replay appends spooled turns
//   only when the call has none, so every outage turn of a call that began with the database up
//   is dropped, an emergency turn included);
// - whether or not an earlier record for the same call was already imported (R13B-1: today a
//   later, non-urgent record for an imported call is hidden or skipped by its id and then
//   compacted away unseen).
// OP-11: an emergency said during an outage is in the stored transcript after replay and raises
// what the emergency path raises for the owner today (one high-priority "Urgent situation
// reported" task and the call's urgent flag), exactly once however many runs and records.
//
// Calls are driven through the real call session (the database switched off mid-call) and the
// session's records are mirrored, in order, into a real spool file read by the file adapter.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type {
	SpoolReadResult,
	SpoolRecord,
} from "../../../src/adapters/spool/port.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
	said,
} from "../../unit/receptionist/support.js";
import {
	EMERGENCY,
	FIRST,
	SPOOL_TAIL,
} from "../../unit/receptionist/w2_13b_never_unscreened_support.js";
import {
	callByProviderId,
	expectEachTurnOnce,
	expectUrgentOnce,
	FileMirror,
	importAudits,
	linesOf,
	NAME,
	pair,
	spoolDir,
	storedPairs,
} from "./w2_13r_support.js";

const LATE = "and the side gate is broken too";
const AFTER = "the water is coming through the ceiling now";

let h: Harness | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	tmp?.remove();
	tmp = undefined;
});

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

/** Greeting and one model turn stored with the database up; then the database goes down. */
async function liveThenOutage(): Promise<Harness> {
	const harness = await openSession({
		is_simulated: false,
		steps: [{ events: say("Okay.") }],
	});
	await collect(harness.session.greet());
	expect(said(await speak(harness, FIRST))).toEqual(["Okay."]);
	// The path ran: the call row already has turns when the outage starts.
	expect(await storedPairs(harness.db, await rowId(harness))).not.toHaveLength(
		0,
	);
	harness.outage.goDown();
	return harness;
}

/** The call's stored row (the session's own id is not the row's when the call began spooled). */
async function rowId(harness: Harness): Promise<string> {
	return (await callByProviderId(harness.db, "call-1")).id;
}

function lastRecord(harness: Harness): SpoolRecord {
	const record = harness.spool.records.at(-1);
	if (record === undefined) throw new Error("no spool record");
	return record;
}

describe("OP-1 / R13B-3: outage turns reach a call row that already has turns", () => {
	test("OP-1a: words said after the outage started are stored, each once, in order", async () => {
		h = await liveThenOutage();
		expect(said(await speak(h, "I also need a new fence")).slice(-2)).toEqual(
			SPOOL_TAIL,
		);
		await speak(h, `my name is ${NAME}`);
		await h.session.end("caller_hangup");
		h.outage.goUp();
		tmp = spoolDir("w2-13r-transcript-");
		const mirror = new FileMirror(h, tmp.dir);
		await mirror.sync();
		const report = await replaySpool(mirror.spool, h.services);
		expect(report.failed).toEqual([]);
		await expectEachTurnOnce(h.db, await rowId(h), h.spool.records);
		// Ordered as the call went: what the record says, in its order.
		expect(await storedPairs(h.db, await rowId(h))).toEqual(
			lastRecord(h).turns.map(pair),
		);
	});

	test("OP-1b: a second run, and a third, add nothing (exactly once across runs)", async () => {
		h = await liveThenOutage();
		await speak(h, "I also need a new fence");
		await h.session.end("caller_hangup");
		h.outage.goUp();
		// A spool that hands the same records out every time (a sidecar lost or never written).
		const report1 = await replaySpool(h.spool, h.services);
		expect(report1.failed).toEqual([]);
		await replaySpool(h.spool, h.services);
		await replaySpool(h.spool, h.services);
		await expectEachTurnOnce(h.db, await rowId(h), h.spool.records);
		expect(await importAudits(h.db, lastRecord(h).spool_id)).toHaveLength(1);
	});
});

describe("OP-11: an emergency said during an outage, on a call row that already has turns", () => {
	test("OP-11a: the emergency turn is in the stored transcript once, with one urgent task and the urgent flag", async () => {
		h = await liveThenOutage();
		await speak(h, EMERGENCY);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(lastRecord(h).urgent).toBe(true);
		h.outage.goUp();
		tmp = spoolDir("w2-13r-emergency-");
		const mirror = new FileMirror(h, tmp.dir);
		await mirror.sync();
		expect((await replaySpool(mirror.spool, h.services)).failed).toEqual([]);
		const callerTurns = (await storedPairs(h.db, await rowId(h))).filter(
			(p) => p === `caller: ${EMERGENCY}`,
		);
		expect(callerTurns, "the emergency words are stored once").toHaveLength(1);
		await expectEachTurnOnce(h.db, await rowId(h), h.spool.records);
		const taskId = await expectUrgentOnce(h.db, await rowId(h));
		// A rerun raises nothing again.
		await replaySpool(new FileLeadSpool(tmp.dir), h.services);
		expect(await expectUrgentOnce(h.db, await rowId(h))).toBe(taskId);
	});

	test("OP-11b (regression pin): an emergency recorded live before the outage is not raised a second time by replay", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }],
		});
		await collect(h.session.greet());
		await speak(h, EMERGENCY);
		const liveTask = await expectUrgentOnce(h.db, await rowId(h));
		h.outage.goDown();
		await speak(h, "please hurry");
		await h.session.end("caller_hangup");
		h.outage.goUp();
		expect((await replaySpool(h.spool, h.services)).failed).toEqual([]);
		expect(await expectUrgentOnce(h.db, await rowId(h))).toBe(liveTask);
	});
});

describe("OP-1 / R13B-1: a later record for a call already imported", () => {
	/**
	 * The database is down from the start (so the first import creates the call row with every
	 * turn, and only R13B-1 is in play); the caller gives a name and accepts the caller ID as
	 * the number, so the fallback finishes, the record is written mid-call and the brain hangs up.
	 */
	async function spooledAndHungUp(): Promise<Harness> {
		const harness = await openSession({ is_simulated: false });
		harness.outage.goDown();
		expect(said(await collect(harness.session.greet())).slice(-2)).toEqual(
			SPOOL_TAIL,
		);
		await speak(harness, `my name is ${NAME}`);
		await speak(harness, "yes");
		// The path ran: the record was written while the call is still up, and the brain hung up.
		expect(harness.spool.records).toHaveLength(1);
		return harness;
	}

	test("OP-1c: late words after the brain's hang-up, written after the first record was imported and compacted, are stored", async () => {
		h = await spooledAndHungUp();
		tmp = spoolDir("w2-13r-later-");
		const mirror = new FileMirror(h, tmp.dir);
		await mirror.sync();
		h.outage.goUp();
		// Run 1: the first record is imported (and, today, compacted away with its id cleared).
		const run1 = await replaySpool(mirror.spool, h.services);
		expect(run1.failed).toEqual([]);
		expect(run1.imported).toBe(1);
		// The caller keeps talking before the transport hangs up; the database is down again.
		h.outage.goDown();
		await speak(h, LATE);
		// The path ran: the session wrote a later record for the same call, without `urgent`.
		expect(h.spool.records).toHaveLength(2);
		expect(lastRecord(h).spool_id).toBe(h.spool.records[0]?.spool_id);
		expect(lastRecord(h).urgent).toBeUndefined();
		expect(await mirror.sync()).toBe(1);
		await h.session.end("caller_hangup");
		await mirror.sync();
		h.outage.goUp();
		const run2 = await replaySpool(new FileLeadSpool(tmp.dir), h.services);
		expect(run2.failed).toEqual([]);
		await replaySpool(new FileLeadSpool(tmp.dir), h.services);
		expect(
			(await storedPairs(h.db, await rowId(h))).filter(
				(p) => p === `caller: ${LATE}`,
			),
			"the late words are stored once",
		).toHaveLength(1);
		await expectEachTurnOnce(h.db, await rowId(h), h.spool.records);
		// OP-2: the later record's line left the spool only once its words were stored.
		expect(linesOf(tmp.file)).toEqual([]);
	});

	test("OP-1d: a later record that lands while the run that imports the first is still going (its id stays listed) is stored on the next run", async () => {
		h = await spooledAndHungUp();
		tmp = spoolDir("w2-13r-during-");
		const mirror = new FileMirror(h, tmp.dir);
		await mirror.sync();
		const session = h;
		const dir = tmp.dir;
		// The second record is written by the brain right after this run's read.
		class LateDuringRun extends FileLeadSpool {
			ran = false;
			override async readPending(): Promise<SpoolReadResult> {
				const result = await super.readPending();
				if (!this.ran) {
					this.ran = true;
					session.outage.goDown();
					await speak(session, LATE);
					await mirror.sync();
					session.outage.goUp();
				}
				return result;
			}
		}
		h.outage.goUp();
		const spool = new LateDuringRun(dir);
		const run1 = await replaySpool(spool, h.services);
		expect(run1.failed).toEqual([]);
		expect(spool.ran).toBe(true);
		// The path ran: the later line is still in the file after run 1.
		expect(linesOf(tmp.file).some((l) => l.includes(LATE))).toBe(true);
		const run2 = await replaySpool(new FileLeadSpool(dir), h.services);
		expect(run2.failed).toEqual([]);
		await replaySpool(new FileLeadSpool(dir), h.services);
		await expectEachTurnOnce(h.db, await rowId(h), h.spool.records);
		expect(linesOf(tmp.file)).toEqual([]);
	});

	test("OP-1e: both attempts handed out in one run (a spool that lists every line): the later words are stored once", async () => {
		h = await spooledAndHungUp();
		await speak(h, LATE);
		expect(h.spool.records).toHaveLength(2);
		await h.session.end("caller_hangup");
		h.outage.goUp();
		expect((await replaySpool(h.spool, h.services)).failed).toEqual([]);
		await replaySpool(h.spool, h.services);
		await expectEachTurnOnce(h.db, await rowId(h), h.spool.records);
	});

	test("OP-11c: an emergency said after the first record was imported is stored once and raises one urgent task", async () => {
		h = await spooledAndHungUp();
		tmp = spoolDir("w2-13r-later-urgent-");
		const mirror = new FileMirror(h, tmp.dir);
		await mirror.sync();
		h.outage.goUp();
		expect((await replaySpool(mirror.spool, h.services)).imported).toBe(1);
		h.outage.goDown();
		await speak(h, AFTER);
		await speak(h, EMERGENCY);
		await mirror.sync();
		await h.session.end("caller_hangup");
		await mirror.sync();
		expect(lastRecord(h).urgent).toBe(true);
		h.outage.goUp();
		expect(
			(await replaySpool(new FileLeadSpool(tmp.dir), h.services)).failed,
		).toEqual([]);
		await replaySpool(new FileLeadSpool(tmp.dir), h.services);
		await expectEachTurnOnce(h.db, await rowId(h), h.spool.records);
		await expectUrgentOnce(h.db, await rowId(h));
	});
});
