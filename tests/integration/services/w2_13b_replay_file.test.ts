// Task 13b, pnpm spool:replay through the file spool (the real reader).
// Part C (restated): records carrying one spool_id replay to exactly one call, however many
// lines carry it.
// Part I: an emergency is not downgraded by an outage. A record may carry an optional boolean
// `urgent`; replay marks such a call urgent and raises the same high-priority urgent task as
// the live path. An old record without the field replays as before. A non-boolean `urgent` is
// refused the way the reader refuses any other malformed field today: the line is reported as
// corrupt (naming the field), kept in the file, and not imported.
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls, tasks } from "../../../src/db/schema.js";
import { PRIORITY_HIGH } from "../../../src/services/intake.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { MemorySpool } from "../cli/spool_memory.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

/** Synthetic, obviously fake caller values; none may appear in an urgent task. */
const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";
const SAID = "there is smoke coming from the panel";
/** The live path's urgent task title (src/receptionist/input_handlers.ts, emergency()). */
const URGENT_TITLE = "Urgent situation reported";
const SPOOL_ID = "00000000-0000-4000-8000-000000000501";

let deps: TestDeps;
let dir: string;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
	dir = mkdtempSync(join(tmpdir(), "w2-13b-spool-"));
});
afterEach(async () => {
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

function record(extra: Record<string, unknown> = {}): SpoolRecord {
	return {
		spool_id: SPOOL_ID,
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: "pc-file-1",
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns: [{ role: "caller", text: SAID }],
		reason: "database_unavailable",
		...extra,
	} as SpoolRecord;
}

/** Writes a line as another writer would, bypassing the adapter's own checks. */
function appendRaw(value: unknown): void {
	appendFileSync(join(dir, "leads.jsonl"), `${JSON.stringify(value)}\n`);
}

async function theCall() {
	const rows = await deps.db
		.select()
		.from(calls)
		.where(eq(calls.providerCallId, "pc-file-1"));
	expect(rows).toHaveLength(1);
	const [row] = rows;
	if (row === undefined) throw new Error("no call row");
	return row;
}

async function tasksOf(callId: string, kind: string) {
	return (await deps.db.select().from(tasks)).filter(
		(t) => t.callId === callId && t.kind === kind,
	);
}

describe("one spool_id replays to one call (Task 13b Part C)", () => {
	test("two lines in the file with the same spool_id: one call, one callback task", async () => {
		const spool = new FileLeadSpool(dir);
		await spool.append(record({ captured: {} }));
		await spool.append(record());
		const report = await replaySpool(spool, deps);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		const call = await theCall();
		expect(await tasksOf(call.id, "callback")).toHaveLength(1);
	});

	test("two records with the same spool_id from another spool: imported once", async () => {
		const spool = new MemorySpool();
		await spool.append(record({ captured: {} }));
		await spool.append(record());
		const report = await replaySpool(spool, deps);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		expect(report.already_imported).toBe(1);
		const call = await theCall();
		expect(await tasksOf(call.id, "callback")).toHaveLength(1);
	});
});

describe("an emergency survives the spool (Task 13b Part I)", () => {
	test("a record marked urgent replays with the urgent flag and the high-priority urgent task", async () => {
		const spool = new FileLeadSpool(dir);
		await spool.append(record({ urgent: true }));
		const pending = await spool.readPending();
		expect(pending.records[0]).toMatchObject({ urgent: true });
		const report = await replaySpool(spool, deps);
		expect(report.imported).toBe(1);
		const call = await theCall();
		expect(call.urgent).toBe(true);
		const urgent = await tasksOf(call.id, "urgent");
		expect(urgent).toHaveLength(1);
		expect(urgent[0]?.priority).toBe(PRIORITY_HIGH);
		expect(urgent[0]?.title).toBe(URGENT_TITLE);
		const text = `${urgent[0]?.title}\n${urgent[0]?.body ?? ""}`;
		for (const value of [NAME, "Zorbo", PHONE, "4165550123", SAID, "smoke"])
			expect(text).not.toContain(value);
		expect(await tasksOf(call.id, "callback")).toHaveLength(1);
		// Replaying again changes nothing.
		await replaySpool(spool, deps);
		expect(await tasksOf(call.id, "urgent")).toHaveLength(1);
	});

	test("control: an old record without the field replays as before, not urgent", async () => {
		const spool = new FileLeadSpool(dir);
		await spool.append(record());
		expect((await replaySpool(spool, deps)).imported).toBe(1);
		const call = await theCall();
		expect(call.urgent).toBe(false);
		expect(await tasksOf(call.id, "urgent")).toEqual([]);
		const callbacks = await tasksOf(call.id, "callback");
		expect(callbacks).toHaveLength(1);
		expect(callbacks[0]?.title).toBe("Callback (recovered from outage)");
	});

	test("control: urgent false replays as not urgent", async () => {
		const spool = new FileLeadSpool(dir);
		appendRaw(record({ urgent: false }));
		expect((await replaySpool(spool, deps)).imported).toBe(1);
		const call = await theCall();
		expect(call.urgent).toBe(false);
		expect(await tasksOf(call.id, "urgent")).toEqual([]);
	});

	test.each([
		["a string", "yes"],
		["a number", 1],
		["null", null],
	])(
		"an urgent field that is %s is refused like any malformed field: reported corrupt, kept, not imported",
		async (_label, value) => {
			appendRaw(record({ urgent: value }));
			const spool = new FileLeadSpool(dir);
			const pending = await spool.readPending();
			expect(pending.records).toEqual([]);
			expect(pending.corrupt_lines).toHaveLength(1);
			expect(pending.corrupt_lines[0]?.line_number).toBe(1);
			expect(pending.corrupt_lines[0]?.reason).toContain("urgent");
			const report = await replaySpool(spool, deps);
			expect(report.imported).toBe(0);
			expect(report.corrupt_lines).toHaveLength(1);
			expect(await deps.db.select().from(calls)).toEqual([]);
			expect(readFileSync(join(dir, "leads.jsonl"), "utf8")).toContain(
				SPOOL_ID,
			);
		},
	);

	test("pin: another malformed field is refused the same way today", async () => {
		appendRaw(record({ reason: 7 }));
		const pending = await new FileLeadSpool(dir).readPending();
		expect(pending.records).toEqual([]);
		expect(pending.corrupt_lines[0]?.reason).toContain("reason");
	});
});
