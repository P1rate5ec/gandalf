// Sweep SB-1: the offline spool commands do not take the brain's start-up lock, and leave it
// alone. `pnpm spool:replay` beside a running brain (its lock held in the spool directory) works
// exactly as without one: it replays, compacts under the rewriters' own lock, and the brain's
// lock is still there, unchanged, afterwards.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import {
	START_LOCK_FILE,
	takeSpoolStartLock,
} from "../../../src/adapters/spool/start_lock.js";
import { runSpoolReplay } from "../../../src/cli/spool_replay.js";
import { calls } from "../../../src/db/schema.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { capture } from "./support.js";

let deps: TestDeps;
let dir: string;
beforeEach(async () => {
	deps = await createTestDeps();
	dir = mkdtempSync(join(tmpdir(), "sb1-replay-"));
});
afterEach(async () => {
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

function record(n: number): SpoolRecord {
	return {
		spool_id: `00000000-0000-4000-8000-00000000005${n}`,
		recorded_at: "2030-01-07T15:00:00.000Z",
		call: {
			provider: "p",
			provider_call_id: `sb1-pc-${n}`,
			from_e164: "+15550100123",
			to_e164: null,
		},
		captured: { name: "Pat Caller", need_summary: "deck" },
		turns: [{ role: "caller", text: "hello" }],
		reason: "database_unavailable",
	};
}

describe("SB-1 spool:replay beside a brain that holds the spool directory", () => {
	test("SB-1 replay imports and compacts as usual; the brain's lock is untouched", async () => {
		const brain = await takeSpoolStartLock(dir);
		if (brain.status !== "held") throw new Error("lock not taken");
		const lockText = readFileSync(join(dir, START_LOCK_FILE), "utf8");
		const spool = new FileLeadSpool(dir);
		await spool.append(record(1));
		await spool.append(record(2));
		const c = capture();
		const code = await runSpoolReplay([], {
			deps,
			defaultDir: dir,
			...c.io,
		});
		expect(code, c.err.join("")).toBe(0);
		expect(c.out.join("")).toMatch(/replayed 2, .* removed from spool file 2/);
		expect(c.err).toEqual([]);
		expect((await deps.db.select().from(calls)).length).toBe(2);
		expect(readFileSync(join(dir, START_LOCK_FILE), "utf8")).toBe(lockText);
		expect(readdirSync(dir)).toContain(START_LOCK_FILE);
		await brain.lock.release();
	});
});
