// Rebuild of task 13c (D-024, D-053), OP-7 (R13B-8) on the embedded database: two replays that
// run at once never import a record twice: one import audit per record, each turn stored once,
// one callback task per call, and between them exactly one run counts each record as imported.
// - OP-7a: both runs are handed the same records (as two `pnpm spool:replay` processes that both
//   read the file before either marked it). Today the "already imported" check runs outside the
//   import's transaction, so both runs import and two import audit rows are written.
// - OP-7b: two file adapters on one directory in one process. Today one run rejects with ENOENT:
//   both adapters write the sidecar through the same temp name (`replayed.json.<pid>.tmp`).
// The real-PostgreSQL proof of the same property is tests/postgres/w2_13r_replay_concurrent.pgtest.ts
// (D-020: this file proves nothing about PostgreSQL).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, type TestDeps } from "./support.js";
import {
	concurrentRecords,
	expectImportedOnce,
	ListingSpool,
	linesOf,
	spoolDir,
} from "./w2_13r_support.js";

let deps: TestDeps;
let tmp: ReturnType<typeof spoolDir>;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
	tmp = spoolDir("w2-13r-concurrent-");
});
afterEach(async () => {
	await deps.close();
	tmp.remove();
});

describe("OP-7: two replays at once (embedded database)", () => {
	test("OP-7a (R13B-8): two runs handed the same records at once import each record once", async () => {
		const records = concurrentRecords();
		const [a, b] = await Promise.all([
			replaySpool(new ListingSpool(records), deps),
			replaySpool(new ListingSpool(records), deps),
		]);
		await expectImportedOnce(deps.db, records);
		expect(a.failed.length + b.failed.length).toBe(0);
		expect(a.imported + b.imported).toBe(records.length);
	});

	test("OP-7b (R13B-8): two file-spool runs at once on one directory import each record once, neither fails, and the file empties", async () => {
		const records = concurrentRecords();
		const writer = new FileLeadSpool(tmp.dir);
		for (const record of records) await writer.append(record);
		const settled = await Promise.allSettled([
			replaySpool(new FileLeadSpool(tmp.dir), deps),
			replaySpool(new FileLeadSpool(tmp.dir), deps),
		]);
		await expectImportedOnce(deps.db, records);
		expect(settled.map((s) => s.status)).toEqual(["fulfilled", "fulfilled"]);
		const imported = settled.reduce(
			(sum, s) => sum + (s.status === "fulfilled" ? s.value.imported : 0),
			0,
		);
		expect(imported).toBe(records.length);
		// A later run finishes whatever either left; nothing is lost on the way.
		await replaySpool(new FileLeadSpool(tmp.dir), deps);
		expect(linesOf(tmp.file)).toEqual([]);
		await expectImportedOnce(deps.db, records);
	});
});
