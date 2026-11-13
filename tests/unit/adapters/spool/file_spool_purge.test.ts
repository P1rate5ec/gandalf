// O-6 part 1: the spool expires only records already imported (listed in
// replayed.json). A record never imported is the only copy of an outage lead and is
// never purged by age; unreadable lines are kept and counted.
import {
	appendFile,
	mkdtemp,
	readFile,
	rm,
	stat,
	utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const CUTOFF = new Date("2029-10-09T15:00:00.000Z");

function record(n: number, name: string, recorded_at: string): SpoolRecord {
	return {
		spool_id: id(n),
		recorded_at,
		call: {
			provider: "sim",
			provider_call_id: `pc-${n}`,
			from_e164: null,
			to_e164: null,
		},
		captured: { name },
		turns: [{ role: "caller", text: "hello" }],
		reason: "db_unavailable",
	};
}

const RECORDS: Record<number, SpoolRecord> = {
	1: record(1, "Old Imported Olga", "2029-09-01T12:00:00.000Z"),
	2: record(2, "Old Pending Pavel", "2029-09-02T12:00:00.000Z"),
	3: record(3, "Recent Rita", "2030-01-06T12:00:00.000Z"),
};

let dir: string;
let spoolPath: string;
let replayedPath: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "spool-purge-"));
	spoolPath = join(dir, "leads.jsonl");
	replayedPath = join(dir, "replayed.json");
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

/** Appends the given records; id 1, when present, is marked imported. */
async function setup(
	ids: readonly number[] = [1, 2, 3],
): Promise<FileLeadSpool> {
	const spool = new FileLeadSpool(dir);
	for (const n of ids) await spool.append(RECORDS[n] as SpoolRecord);
	if (ids.includes(1)) await spool.markReplayed([id(1)]);
	return spool;
}

const FIRST_CASE = {
	removed_replayed: 1,
	kept_unreplayed: 2,
	oldest_unreplayed_at: "2029-09-02T12:00:00.000Z",
	corrupt_kept: 0,
	skipped: false,
};

describe("FileLeadSpool.purgeOlderThan", () => {
	test("removes only imported records older than the cutoff", async () => {
		const spool = await setup();
		expect(await spool.purgeOlderThan(CUTOFF, { dry_run: false })).toEqual(
			FIRST_CASE,
		);
		expect((await spool.readPending()).records.map((r) => r.spool_id)).toEqual([
			id(2),
			id(3),
		]);
		const text = await readFile(spoolPath, "utf8");
		expect(text).not.toContain("Olga");
		expect(text).toContain("Pavel");
		const replayed = JSON.parse(
			await readFile(replayedPath, "utf8"),
		) as string[];
		expect(replayed).not.toContain(id(1));
		expect((await stat(spoolPath)).mode & 0o777).toBe(0o600);
	});

	test("a record never imported is kept however old", async () => {
		const spool = await setup([2]);
		const before = await readFile(spoolPath);
		const result = await spool.purgeOlderThan(
			new Date("2031-01-01T00:00:00.000Z"),
			{ dry_run: false },
		);
		expect(result).toMatchObject({ removed_replayed: 0, kept_unreplayed: 1 });
		expect((await readFile(spoolPath)).equals(before)).toBe(true);
	});

	test("dry run counts and changes nothing", async () => {
		const spool = await setup();
		const before = await readFile(spoolPath);
		expect(await spool.purgeOlderThan(CUTOFF, { dry_run: true })).toEqual(
			FIRST_CASE,
		);
		expect((await readFile(spoolPath)).equals(before)).toBe(true);
	});

	test("dry run leaves the replayed-records file unchanged", async () => {
		const spool = await setup();
		const before = await readFile(replayedPath);
		expect(await spool.purgeOlderThan(CUTOFF, { dry_run: true })).toMatchObject(
			{ removed_replayed: 1 },
		);
		expect((await readFile(replayedPath)).equals(before)).toBe(true);
	});

	test("an unreadable line is always kept and counted", async () => {
		const spool = await setup();
		await appendFile(spoolPath, "not json\n");
		const old = new Date("2029-09-03T00:00:00Z");
		await utimes(spoolPath, old, old);
		const result = await spool.purgeOlderThan(CUTOFF, { dry_run: false });
		expect(result).toMatchObject({ corrupt_kept: 1 });
		expect(await readFile(spoolPath, "utf8")).toContain("not json");
	});

	test("a missing spool is zero", async () => {
		const spool = new FileLeadSpool(dir);
		expect(await spool.purgeOlderThan(CUTOFF, { dry_run: false })).toEqual({
			removed_replayed: 0,
			kept_unreplayed: 0,
			oldest_unreplayed_at: null,
			corrupt_kept: 0,
			skipped: false,
		});
	});
});
