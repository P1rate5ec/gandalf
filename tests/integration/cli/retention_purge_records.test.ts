// O-6 part 1: `pnpm retention:purge` also expires call data, business records and
// imported spool records. Dry run by default; --confirm applies. Counts only.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type {
	LeadSpool,
	SpoolPurge,
} from "../../../src/adapters/spool/port.js";
import { runRetentionPurge } from "../../../src/cli/retention_purge.js";
import { calls, leads, toolInvocations } from "../../../src/db/schema.js";
import { checksumAllTables } from "../http/support.js";
import { createTestDeps, START, type TestDeps } from "../services/support.js";
import { MemorySpool } from "./spool_memory.js";
import { capture } from "./support.js";

class PurgeableSpool extends MemorySpool {
	async purgeOlderThan(): Promise<SpoolPurge> {
		return {
			removed_replayed: 0,
			kept_unreplayed: 1,
			oldest_unreplayed_at: "2029-09-02T12:00:00.000Z",
			corrupt_kept: 0,
			skipped: false,
		};
	}
}

const DAY = 86_400_000;
let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({
		retention: { transcript_days: 30, record_days: 365 },
	});
	const [oldCall] = await deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "t",
			providerCallId: "old",
			fromE164: "+14165550101",
			summary: "old summary",
			startedAt: new Date(START.getTime() - 40 * DAY),
		})
		.returning();
	await deps.db.insert(toolInvocations).values({
		callId: oldCall?.id as string,
		toolCallId: "tc-1",
		toolName: "request_callback",
		args: { reason: "call me" },
		result: { status: "ok" },
		status: "ok",
	});
	await deps.db.insert(leads).values([
		{
			contactId: null,
			kind: "construction",
			status: "lost",
			details: "old lead text",
			updatedAt: new Date(START.getTime() - 400 * DAY),
		},
		{
			contactId: null,
			kind: "construction",
			status: "new",
			details: "open lead text",
			updatedAt: new Date(START.getTime() - 400 * DAY),
		},
	]);
});
afterEach(async () => {
	await deps.close();
});

/** A real file spool that records the options each purge is called with. */
class RecordingFileSpool extends FileLeadSpool {
	readonly options: { dry_run: boolean }[] = [];
	override async purgeOlderThan(
		cutoff: Date,
		options: { dry_run: boolean },
	): Promise<SpoolPurge> {
		this.options.push(options);
		return super.purgeOlderThan(cutoff, options);
	}
}

function spoolRecord(n: number, name: string, recorded_at: string) {
	return {
		spool_id: `00000000-0000-4000-8000-00000000000${n}`,
		recorded_at,
		call: {
			provider: "sim",
			provider_call_id: `pc-${n}`,
			from_e164: null,
			to_e164: null,
		},
		captured: { name },
		turns: [{ role: "caller" as const, text: "hello" }],
		reason: "db_unavailable",
	};
}

const run = async (
	argv: string[],
	spool: LeadSpool | null = new PurgeableSpool(),
) => {
	const c = capture();
	const code = await runRetentionPurge(
		argv,
		spool === null ? { deps, ...c.io } : { deps, spool, ...c.io },
	);
	return { code, ...c };
};

const SKIPPED =
	/skipped: 0 inactive contacts with open work, 1 open or pending records, 0 records of kept contacts/;
const SPOOL_KEPT =
	/kept 1 records never imported \(oldest 2029-09-02T12:00:00\.000Z, 127 days old\)/;

describe("pnpm retention:purge, records and spool (O-6)", () => {
	test("dry run counts call data, records, skips and the spool, and changes nothing", async () => {
		const before = await checksumAllTables(deps);
		const r = await run([]);
		expect(r.code).toBe(0);
		const text = r.out.join("");
		expect(text).toMatch(
			/would blank 1 call records, 1 tool invocations, 0 pending actions/,
		);
		// The old call is 40 days old, inside record_days 365.
		expect(text).toMatch(
			/would remove 0 contacts and up to 0 call numbers, 1 leads/,
		);
		expect(text).toMatch(SKIPPED);
		expect(text).toMatch(SPOOL_KEPT);
		expect(await checksumAllTables(deps)).toEqual(before);
	});

	test("--confirm blanks expired call data and closed records and keeps open work", async () => {
		const r = await run(["--confirm"]);
		expect(r.code).toBe(0);
		const text = r.out.join("");
		expect(text).toMatch(/blanked \d+ transcript turns/);
		expect(text).toMatch(
			/call data before .* \(retention\.transcript_days 30 days\): calls 1, tool invocations 1, pending actions 0\./,
		);
		expect(text).toMatch(
			/records inactive since .* \(retention\.record_days 365 days\): contacts 0, call numbers 0, leads 1, tasks 0, appointments 0, product requests 0, messages 0\./,
		);
		expect(text).toMatch(SKIPPED);
		expect(text).toMatch(SPOOL_KEPT);
		const [open] = await deps.db
			.select()
			.from(leads)
			.where(eq(leads.status, "new"));
		expect(open?.details).toBe("open lead text");
	});

	test("no output line holds record text or a run of 7 or more digits", async () => {
		const dry = await run([]);
		const confirmed = await run(["--confirm"]);
		const lines = [...dry.out, ...dry.err, ...confirmed.out, ...confirmed.err]
			.join("")
			.split("\n");
		for (const line of lines) {
			expect(line).not.toContain("old lead text");
			expect(line).not.toContain("open lead text");
			expect(line).not.toMatch(/\d{7,}/);
		}
	});

	test("without a spool it warns that spool files were not checked", async () => {
		const r = await run([], null);
		expect([...r.out, ...r.err].join("")).toContain(
			"retention:purge: warning: no spool configured; spool files were not checked.",
		);
	});

	test("the default run passes dry run to the spool and changes no spool file; --confirm removes imported old records", async () => {
		const dir = await mkdtemp(join(tmpdir(), "spool-cli-"));
		try {
			const spool = new RecordingFileSpool(dir);
			await spool.append(
				spoolRecord(1, "Old Imported Olga", "2029-09-01T12:00:00.000Z"),
			);
			await spool.append(
				spoolRecord(2, "Old Pending Pavel", "2029-09-02T12:00:00.000Z"),
			);
			await spool.markReplayed(["00000000-0000-4000-8000-000000000001"]);
			const spoolPath = join(dir, "leads.jsonl");
			const replayedPath = join(dir, "replayed.json");
			const spoolBefore = await readFile(spoolPath);
			const replayedBefore = await readFile(replayedPath);

			const dry = await run([], spool);
			expect(dry.code).toBe(0);
			expect(spool.options).toEqual([{ dry_run: true }]);
			expect(dry.out.join("")).toMatch(
				/spool: would remove 1 imported records/,
			);
			expect(dry.out.join("")).toMatch(SPOOL_KEPT);
			expect((await readFile(spoolPath)).equals(spoolBefore)).toBe(true);
			expect((await readFile(replayedPath)).equals(replayedBefore)).toBe(true);

			// Task 8 Part A: --confirm refuses while Pavel's record is not imported, and
			// touches no spool file; once it is imported, both old records are removed.
			const refused = await run(["--confirm"], spool);
			expect(refused.code).toBe(1);
			expect(refused.err.join("")).toContain(
				"retention:purge: refused: 1 spool records have not been imported and 0 lines are unreadable.",
			);
			expect(spool.options).toEqual([{ dry_run: true }]);
			expect((await readFile(spoolPath)).equals(spoolBefore)).toBe(true);
			expect((await readFile(replayedPath)).equals(replayedBefore)).toBe(true);
			await spool.markReplayed(["00000000-0000-4000-8000-000000000002"]);

			const confirmed = await run(["--confirm"], spool);
			expect(confirmed.code).toBe(0);
			expect(spool.options).toEqual([{ dry_run: true }, { dry_run: false }]);
			expect(confirmed.out.join("")).toMatch(
				/spool: removed 2 imported records/,
			);
			expect(confirmed.out.join("")).toMatch(/kept 0 records never imported/);
			const text = await readFile(spoolPath, "utf8");
			expect(text).not.toContain("Olga");
			expect(text).not.toContain("Pavel");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
