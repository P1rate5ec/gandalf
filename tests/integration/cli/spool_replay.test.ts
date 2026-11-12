import { appendFileSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { runSpoolReplay } from "../../../src/cli/spool_replay.js";
import { calls } from "../../../src/db/schema.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { capture } from "./support.js";

let deps: TestDeps;
let dir: string;
beforeEach(async () => {
	deps = await createTestDeps();
	dir = mkdtempSync(join(tmpdir(), "spool-cli-"));
});
afterEach(async () => {
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

function record(n: number): SpoolRecord {
	return {
		spool_id: `00000000-0000-4000-8000-00000000000${n}`,
		recorded_at: "2030-01-07T15:00:00.000Z",
		call: {
			provider: "p",
			provider_call_id: `pc-${n}`,
			from_e164: "+15550100123",
			to_e164: null,
		},
		captured: {
			name: "Pat Caller",
			phone: "+15550100123",
			need_summary: "deck",
		},
		turns: [{ role: "caller", text: "hello" }],
		reason: "database_unavailable",
	};
}

const run = async (argv: string[]) => {
	const c = capture();
	const code = await runSpoolReplay(argv, { deps, defaultDir: dir, ...c.io });
	return { code, ...c };
};

describe("pnpm spool:replay", () => {
	test("replays pending records, prints counts, and is idempotent", async () => {
		const spool = new FileLeadSpool(dir);
		await spool.append(record(1));
		await spool.append(record(2));
		const first = await run([]);
		expect(first.code).toBe(0);
		expect(first.out.join("")).toMatch(/replayed\D+2/i);
		expect((await deps.db.select().from(calls)).length).toBe(2);
		const second = await run([]);
		expect(second.code).toBe(0);
		expect(second.out.join("")).toMatch(/replayed\D+0/i);
		expect((await deps.db.select().from(calls)).length).toBe(2);
	});

	test("skipped counts records already imported", async () => {
		const spool = new FileLeadSpool(dir);
		await spool.append(record(1));
		await run([]);
		// The replayed marker is lost (a crash after import, before marking): the
		// record is skipped as already imported, never duplicated.
		unlinkSync(join(dir, "replayed.json"));
		const again = await run([]);
		expect(again.out.join("")).toMatch(/skipped\D+1/i);
		expect((await deps.db.select().from(calls)).length).toBe(1);
	});

	test("a corrupt line still replays the good records, then exits 1", async () => {
		const spool = new FileLeadSpool(dir);
		await spool.append(record(1));
		appendFileSync(join(dir, "leads.jsonl"), "{ this is not json\n");
		await spool.append(record(2));
		const r = await run([]);
		expect(r.code).toBe(1);
		expect(r.out.join("")).toMatch(/replayed\D+2/i);
		expect(r.out.join("")).toMatch(/corrupt\D+1/i);
		expect((await deps.db.select().from(calls)).length).toBe(2);
	});

	test("--dir selects the spool directory; unknown flag exits 2", async () => {
		const other = mkdtempSync(join(tmpdir(), "spool-cli-other-"));
		await new FileLeadSpool(other).append(record(3));
		const r = await run(["--dir", other]);
		expect(r.code).toBe(0);
		expect((await deps.db.select().from(calls)).length).toBe(1);
		rmSync(other, { recursive: true, force: true });
		expect((await run(["--nope"])).code).toBe(2);
	});

	test("an empty spool is a clean no-op", async () => {
		const r = await run([]);
		expect(r.code).toBe(0);
		expect(r.out.join("")).toMatch(/replayed\D+0/i);
	});
});
