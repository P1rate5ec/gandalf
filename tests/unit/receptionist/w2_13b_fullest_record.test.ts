// Task 13b Part N (fix round 1, review Important 1): the fullest record wins, and an emergency
// is never lost to "already imported". The reviewer's sequence, through the real file spool: in
// spool mode the name is given and the finishing `1` writes a record that lands but reports
// failure; the caller then says an emergency phrase and hears the script; that turn writes a
// second record with the same spool_id, `urgent: true` and more turns. After replay the call is
// urgent, with one urgent task, and its transcript has the emergency turn. Replayed between the
// two writes and again after the second, the second run counts `already_imported` and still
// marks the imported call urgent, once. Calls are real (`is_simulated: false`).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls, tasks } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
	said,
	turnsOf,
} from "./support.js";
import {
	EMERGENCY,
	NAME,
	scriptAt,
	URGENT_TITLE,
} from "./w2_13b_never_unscreened_support.js";

let h: Harness | undefined;
let dir: string | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

/**
 * The session writes through the real file spool (and keeps a copy in `h.spool.records`); the
 * first write lands on disk and then reports failure.
 */
function fileSpoolLandingThenFailing(harness: Harness): FileLeadSpool {
	dir = mkdtempSync(join(tmpdir(), "w2-13b-fullest-"));
	const file = new FileLeadSpool(dir);
	let failed = false;
	harness.spool.append = async (record: SpoolRecord) => {
		await file.append(record);
		harness.spool.records.push(structuredClone(record));
		if (!failed) {
			failed = true;
			throw new Error("fsync failed after the line was written");
		}
	};
	return file;
}

/** Spool mode, the name given, and the finishing `1`, whose record lands but reports failure. */
async function firstRecordLanded(
	greeting: "database up" | "database down",
): Promise<{
	harness: Harness;
	file: FileLeadSpool;
}> {
	const harness = await openSession({ is_simulated: false });
	const file = fileSpoolLandingThenFailing(harness);
	if (greeting === "database down") harness.outage.goDown();
	expect(said(await collect(harness.session.greet())).at(-1)).toBe(
		greeting === "database down"
			? LINES.fallback_ask_name
			: LINES.open_question,
	);
	if (greeting === "database up") {
		harness.outage.goDown();
		expect(said(await speak(harness, "hello")).at(-1)).toBe(
			LINES.fallback_ask_name,
		);
	}
	expect(said(await speak(harness, NAME))).toEqual([
		LINES.fallback_ask_use_caller_id,
	]);
	await collect(
		harness.session.handleInput({ kind: "dtmf", digits: "1" }),
	).catch(() => undefined);
	expect(harness.spool.records).toHaveLength(1);
	expect(harness.spool.records[0]?.urgent).not.toBe(true);
	return { harness, file };
}

/** The emergency phrase after the failed write: the script, and a second record for the same id. */
async function emergencyAfterwards(harness: Harness): Promise<void> {
	harness.outage.goDown();
	scriptAt(harness, said(await speak(harness, EMERGENCY)));
	await harness.session.end("caller_hangup").catch(() => undefined);
	const [first, second] = harness.spool.records;
	expect(harness.spool.records).toHaveLength(2);
	expect(second?.spool_id).toBe(first?.spool_id);
	expect(second?.urgent).toBe(true);
	expect(second?.turns.length ?? 0).toBeGreaterThan(first?.turns.length ?? 0);
	expect(second?.turns.map((t) => t.text)).toContain(EMERGENCY);
	expect(first?.turns.map((t) => t.text)).not.toContain(EMERGENCY);
}

/** The call row for the session's provider call id (replay may have created it). */
async function theCall(harness: Harness) {
	const rows = await harness.db
		.select()
		.from(calls)
		.where(eq(calls.providerCallId, "call-1"));
	expect(rows).toHaveLength(1);
	const [row] = rows;
	if (row === undefined) throw new Error("no call row");
	return row;
}

async function tasksOf(harness: Harness, kind: string) {
	const call = await theCall(harness);
	return (await harness.db.select().from(tasks)).filter(
		(t) => t.callId === call.id && t.kind === kind,
	);
}

async function expectImportedUrgentOnce(harness: Harness): Promise<string> {
	expect((await theCall(harness)).urgent).toBe(true);
	const urgent = await tasksOf(harness, "urgent");
	expect(urgent).toHaveLength(1);
	expect(urgent[0]?.title).toBe(URGENT_TITLE);
	expect(await tasksOf(harness, "callback")).toHaveLength(1);
	return urgent[0]?.id ?? "";
}

describe("the fullest record for a spool_id wins (Task 13b Part N)", () => {
	test("both records in the file, one replay (the database down from the greeting): the call is urgent once and its transcript has the emergency turn", async () => {
		const { harness, file } = await firstRecordLanded("database down");
		h = harness;
		await emergencyAfterwards(h);
		h.outage.goUp();
		// The path ran: no call row until replay creates it from the record.
		expect(
			await h.db.select().from(calls).where(eq(calls.providerCallId, "call-1")),
		).toEqual([]);
		const report = await replaySpool(file, h.services);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		await expectImportedUrgentOnce(h);
		const texts = (await turnsOf(h.db, (await theCall(h)).id)).map(
			(t) => t.text,
		);
		expect(texts).toContain(EMERGENCY);
	});

	test("replayed between the two writes and after the second: already_imported, and the call is marked urgent once", async () => {
		const { harness, file } = await firstRecordLanded("database up");
		h = harness;
		h.outage.goUp();
		const first = await replaySpool(file, h.services);
		expect(first.failed).toEqual([]);
		expect(first.imported).toBe(1);
		// The path ran: the first record imported an ordinary callback.
		expect((await theCall(h)).urgent).toBe(false);
		expect(await tasksOf(h, "callback")).toHaveLength(1);
		await emergencyAfterwards(h);
		h.outage.goUp();
		const second = await replaySpool(file, h.services);
		expect(second.failed).toEqual([]);
		expect(second.imported).toBe(0);
		expect(second.already_imported).toBe(1);
		const taskId = await expectImportedUrgentOnce(h);
		// A third run changes nothing.
		const third = await replaySpool(file, h.services);
		expect(third.failed).toEqual([]);
		expect(third.imported).toBe(0);
		expect(await expectImportedUrgentOnce(h)).toBe(taskId);
	});
});
