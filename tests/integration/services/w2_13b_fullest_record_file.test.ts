// Task 13b Part N (fix round 1, review Important 1), at the reader and at replay:
// (1) a spool file holding several valid records with one spool_id: the LAST valid one is the
//     record for that id; a corrupt last line is reported as today and the last VALID record
//     is used;
// (2) a record whose id is already imported, `urgent: true`, while the imported call is not
//     urgent: replay applies Part I's urgent step to that call, once; `already_imported` is
//     counted as today.
// Records without `urgent` behave as today (control).
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls, callTurns, tasks } from "../../../src/db/schema.js";
import { PRIORITY_HIGH } from "../../../src/services/intake.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { MemorySpool } from "../cli/spool_memory.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

/** Synthetic, obviously fake caller values. */
const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";
const SAID = "there is smoke coming from the panel";
const URGENT_TITLE = "Urgent situation reported";
const SPOOL_ID = "00000000-0000-4000-8000-000000000601";

let deps: TestDeps;
let dir: string;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
	dir = mkdtempSync(join(tmpdir(), "w2-13b-fullest-file-"));
});
afterEach(async () => {
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

/** The first attempt (no emergency yet) and the later, fuller one. */
function attempt(
	which: "first" | "later",
	extra: Record<string, unknown> = {},
): SpoolRecord {
	const turns: SpoolRecord["turns"] = [{ role: "caller", text: "hello" }];
	if (which === "later") turns.push({ role: "caller", text: SAID });
	return {
		spool_id: SPOOL_ID,
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: "pc-fullest-1",
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns,
		reason: "database_unavailable",
		...extra,
	} as SpoolRecord;
}

function appendRaw(value: unknown): void {
	appendFileSync(join(dir, "leads.jsonl"), `${JSON.stringify(value)}\n`);
}

async function theCall() {
	const rows = await deps.db
		.select()
		.from(calls)
		.where(eq(calls.providerCallId, "pc-fullest-1"));
	expect(rows).toHaveLength(1);
	const [row] = rows;
	if (row === undefined) throw new Error("no call row");
	return row;
}

async function tasksOf(kind: string) {
	const call = await theCall();
	return (await deps.db.select().from(tasks)).filter(
		(t) => t.callId === call.id && t.kind === kind,
	);
}

async function callerTexts(): Promise<string[]> {
	const call = await theCall();
	return (
		await deps.db.select().from(callTurns).where(eq(callTurns.callId, call.id))
	).map((t) => t.text);
}

async function expectUrgentOnce(): Promise<string> {
	expect((await theCall()).urgent).toBe(true);
	const urgent = await tasksOf("urgent");
	expect(urgent).toHaveLength(1);
	expect(urgent[0]?.title).toBe(URGENT_TITLE);
	expect(urgent[0]?.priority).toBe(PRIORITY_HIGH);
	expect(await tasksOf("callback")).toHaveLength(1);
	return urgent[0]?.id ?? "";
}

describe("the last valid record for a spool_id is the record (Task 13b Part N, reader)", () => {
	test("first without the emergency, later with it: the later one is read and replayed", async () => {
		appendRaw(attempt("first"));
		appendRaw(attempt("later", { urgent: true }));
		const spool = new FileLeadSpool(dir);
		const pending = await spool.readPending();
		expect(pending.corrupt_lines).toEqual([]);
		expect(pending.records).toHaveLength(1);
		expect(pending.records[0]?.urgent).toBe(true);
		const report = await replaySpool(spool, deps);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		await expectUrgentOnce();
		expect(await callerTexts()).toContain(SAID);
	});

	test("a corrupt last line for the id: the last valid record is used and the line is reported as today", async () => {
		appendRaw(attempt("first"));
		appendRaw(attempt("later", { urgent: true }));
		appendRaw(attempt("later", { urgent: "yes" }));
		const spool = new FileLeadSpool(dir);
		const pending = await spool.readPending();
		expect(pending.corrupt_lines).toHaveLength(1);
		expect(pending.corrupt_lines[0]?.line_number).toBe(3);
		expect(pending.corrupt_lines[0]?.reason).toContain("urgent");
		expect(pending.records).toHaveLength(1);
		expect(pending.records[0]?.urgent).toBe(true);
		expect(pending.records[0]?.turns.map((t) => t.text)).toContain(SAID);
		const report = await replaySpool(spool, deps);
		expect(report.imported).toBe(1);
		expect(report.corrupt_lines).toHaveLength(1);
		await expectUrgentOnce();
	});

	test("control: two records without `urgent`: one call, one callback task, not urgent", async () => {
		appendRaw(attempt("first"));
		appendRaw(attempt("later"));
		const spool = new FileLeadSpool(dir);
		const report = await replaySpool(spool, deps);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		expect((await theCall()).urgent).toBe(false);
		expect(await tasksOf("urgent")).toEqual([]);
		expect(await tasksOf("callback")).toHaveLength(1);
	});
});

describe("an urgent record whose id is already imported marks the call urgent (Task 13b Part N, replay)", () => {
	test("both records listed: imported 1, already_imported 1, the call urgent with one urgent task; a rerun adds nothing", async () => {
		const spool = new MemorySpool();
		await spool.append(attempt("first"));
		await spool.append(attempt("later", { urgent: true }));
		const report = await replaySpool(spool, deps);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		expect(report.already_imported).toBe(1);
		const taskId = await expectUrgentOnce();
		const again = await replaySpool(spool, deps);
		expect(again.imported).toBe(0);
		expect(again.already_imported).toBe(2);
		expect(await expectUrgentOnce()).toBe(taskId);
	});

	test("control: both listed without `urgent`: imported 1, already_imported 1, not urgent", async () => {
		const spool = new MemorySpool();
		await spool.append(attempt("first"));
		await spool.append(attempt("later"));
		const report = await replaySpool(spool, deps);
		expect(report.imported).toBe(1);
		expect(report.already_imported).toBe(1);
		expect((await theCall()).urgent).toBe(false);
		expect(await tasksOf("urgent")).toEqual([]);
	});
});
