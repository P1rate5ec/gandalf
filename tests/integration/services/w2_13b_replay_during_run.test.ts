// Task 13b Part P (fix round 2, re-review Important 1): a record that lands while a replay runs
// is never deleted unseen. Compaction removes only the lines the run read; anything appended
// after the read stays for the next run; a record whose id is already imported is still handed
// to replay (exactly once through its import audit; Part N's urgent step when it is urgent).
// A file that changed under a run is never left shorter than what the run did not read.
//
// The seams. Another writer (the brain during an outage) appends a raw line:
// - after the run's read: `InterleavingSpool` overrides `readPending`, calls the real one, then
//   appends (the run has its records; compaction comes later);
// - inside compaction: `node:fs/promises` `readFile` is a pass-through spy; armed after the
//   run's read (the same hook), the next read of leads.jsonl appends first, so the file changes after compaction took its `before` stat
//   and the rewrite is skipped.
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type {
	SpoolReadResult,
	SpoolRecord,
} from "../../../src/adapters/spool/port.js";
import { calls, tasks } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

vi.mock("node:fs/promises", async (importActual) => {
	const actual = await importActual<typeof FsPromises>();
	return { ...actual, readFile: vi.fn(actual.readFile) };
});

/** Synthetic, obviously fake caller values. */
const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";
const SAID = "there is smoke coming from the panel";
const URGENT_TITLE = "Urgent situation reported";
const ID = "00000000-0000-4000-8000-000000000901";
const NEW_ID = "00000000-0000-4000-8000-000000000902";

let deps: TestDeps;
let dir: string;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
	dir = mkdtempSync(join(tmpdir(), "w2-13b-during-run-"));
});
afterEach(async () => {
	vi.mocked(readFile).mockReset();
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

function record(
	spool_id: string,
	provider_call_id: string,
	extra: Record<string, unknown> = {},
): SpoolRecord {
	return {
		spool_id,
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id,
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns: [{ role: "caller", text: "hello" }],
		reason: "database_unavailable",
		...extra,
	} as SpoolRecord;
}

/** The first attempt (no flag) and the later one (the emergency turn, `urgent: true`). */
const FIRST = JSON.stringify(record(ID, "pc-run-1"));
const LATER = JSON.stringify(
	record(ID, "pc-run-1", {
		urgent: true,
		turns: [
			{ role: "caller", text: "hello" },
			{ role: "caller", text: SAID },
		],
	}),
);
const OTHER = JSON.stringify(record(NEW_ID, "pc-run-2"));

const spoolFile = () => join(dir, "leads.jsonl");

/** Another writer's append: one raw line, outside the adapter. */
function appendLine(line: string): void {
	appendFileSync(spoolFile(), `${line}\n`);
}

function remainingLines(): string[] {
	try {
		return readFileSync(spoolFile(), "utf8")
			.split("\n")
			.filter((l) => l !== "");
	} catch {
		return [];
	}
}

/** A file spool whose next read is followed by another writer's append (once). */
class InterleavingSpool extends FileLeadSpool {
	afterRead: (() => void) | undefined;
	override async readPending(): Promise<SpoolReadResult> {
		const result = await super.readPending();
		const hook = this.afterRead;
		this.afterRead = undefined;
		hook?.();
		return result;
	}
}

/** Armed: the next read of leads.jsonl (compaction's) is preceded by another writer's append. */
const insideCompaction = { appended: false };
function appendInsideCompaction(line: string): void {
	insideCompaction.appended = false;
	const actual = vi.mocked(readFile).getMockImplementation();
	let armed = true;
	vi.mocked(readFile).mockImplementation((async (...args: unknown[]) => {
		if (armed && String(args[0]).endsWith("leads.jsonl")) {
			armed = false;
			appendLine(line);
			insideCompaction.appended = true;
		}
		return (actual as (...a: unknown[]) => unknown)(...args);
	}) as typeof readFile);
}

async function theCall(provider_call_id = "pc-run-1") {
	const rows = await deps.db
		.select()
		.from(calls)
		.where(eq(calls.providerCallId, provider_call_id));
	expect(rows).toHaveLength(1);
	const [row] = rows;
	if (row === undefined) throw new Error("no call row");
	return row;
}

async function urgentTasks() {
	const call = await theCall();
	return (await deps.db.select().from(tasks)).filter(
		(t) => t.callId === call.id && t.kind === "urgent",
	);
}

async function expectUrgentOnce(): Promise<string> {
	expect((await theCall()).urgent).toBe(true);
	const urgent = await urgentTasks();
	expect(urgent).toHaveLength(1);
	expect(urgent[0]?.title).toBe(URGENT_TITLE);
	return urgent[0]?.id ?? "";
}

describe("a record that lands while a replay runs is never deleted unseen (Task 13b Part P)", () => {
	test("P4: the urgent same-id record appended after the read stays, and the next run marks the call urgent once", async () => {
		appendLine(FIRST);
		const spool = new InterleavingSpool(dir);
		spool.afterRead = () => appendLine(LATER);
		const run1 = await replaySpool(spool, deps);
		expect(run1.failed).toEqual([]);
		expect(run1.imported).toBe(1);
		// The path ran: the first record imported an ordinary call.
		expect((await theCall()).urgent).toBe(false);
		expect(remainingLines()).toEqual([LATER]);
		const run2 = await replaySpool(spool, deps);
		expect(run2.failed).toEqual([]);
		expect(run2.imported).toBe(0);
		expect(run2.already_imported).toBe(1);
		const taskId = await expectUrgentOnce();
		const run3 = await replaySpool(spool, deps);
		expect(run3.failed).toEqual([]);
		expect(run3.imported).toBe(0);
		expect(await expectUrgentOnce()).toBe(taskId);
		expect(remainingLines()).toEqual([]);
	});

	test("second route: the append lands inside compaction (today it skips); the next run still hands the later record to replay", async () => {
		appendLine(FIRST);
		const spool = new InterleavingSpool(dir);
		// Armed after the run's read, so the next read of the file is compaction's.
		spool.afterRead = () => appendInsideCompaction(LATER);
		const run1 = await replaySpool(spool, deps);
		expect(run1.failed).toEqual([]);
		expect(run1.imported).toBe(1);
		// The path ran: the file changed under compaction (today the rewrite is skipped and the
		// id stays listed). Nothing the run did not read is removed: the later line is still
		// there, and at most the line the run read is gone.
		expect(insideCompaction.appended).toBe(true);
		expect([[FIRST, LATER], [LATER]]).toContainEqual(remainingLines());
		expect((await theCall()).urgent).toBe(false);
		const run2 = await replaySpool(spool, deps);
		expect(run2.failed).toEqual([]);
		expect(run2.imported).toBe(0);
		expect(run2.already_imported).toBeGreaterThanOrEqual(1);
		const taskId = await expectUrgentOnce();
		const run3 = await replaySpool(spool, deps);
		expect(run3.failed).toEqual([]);
		expect(run3.imported).toBe(0);
		expect(await expectUrgentOnce()).toBe(taskId);
		expect(remainingLines()).toEqual([]);
	});

	test("control: a record with a NEW id appended during a run stays and is imported on the next run", async () => {
		appendLine(FIRST);
		const spool = new InterleavingSpool(dir);
		spool.afterRead = () => appendLine(OTHER);
		const run1 = await replaySpool(spool, deps);
		expect(run1.imported).toBe(1);
		expect(remainingLines()).toEqual([OTHER]);
		const run2 = await replaySpool(spool, deps);
		expect(run2.failed).toEqual([]);
		expect(run2.imported).toBe(1);
		await theCall("pc-run-2");
		expect(remainingLines()).toEqual([]);
	});
});
