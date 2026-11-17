// OP-14 (review OR-3): a record that exists only in a held file after a rewrite crashed between
// its rename and its tail copy is imported by the NEXT replay, even when the rewrite lock cannot
// be proven dead (a lock naming pid 1, another host name, a garbage lock): replay reads the
// whole lines held past a held file's offset, read-only. Nothing is imported twice when the
// fold later runs, the fold still clears the held file off the disk (the mutation "fold of
// leftovers switched off" is caught), and the command says why compaction was skipped.
// The crashed state is built exactly as the reviewer's probe or_crash.test.ts builds it.
import {
	appendFileSync,
	linkSync,
	readdirSync,
	readFileSync,
	renameSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { lineOf } from "../../../src/adapters/spool/spool_lines.js";
import { runSpoolReplay } from "../../../src/cli/spool_replay.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { capture } from "../cli/support.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	callByProviderId,
	expectEachTurnOnce,
	expectUrgentOnce,
	importAudits,
	spoolDir,
	tasksOfCall,
} from "./w2_13r_support.js";

let deps: TestDeps | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
	tmp?.remove();
	tmp = undefined;
});

const URGENT_WORDS = "gas leak, please send someone";
const TOKEN = "11111111-1111-4111-8111-111111111111";

function rec(n: number, text: string): SpoolRecord {
	return {
		spool_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: `pc-crash-${n}`,
			from_e164: "+14165550123",
			to_e164: null,
		},
		captured: { name: "Zorbo Testcaller" },
		turns: [{ role: "caller", text }],
		reason: "database_unavailable",
	};
}
const URGENT = (): SpoolRecord => ({ ...rec(3, URGENT_WORDS), urgent: true });

/**
 * A rewrite that crashed after its rename and before its tail copy: the lock and the held link
 * are left; the urgent record had landed in the old file after the snapshot (its append
 * resolved: same inode), so it is now only in the held file.
 */
function crashedRewrite(dir: string, lock: string): void {
	const file = join(dir, "leads.jsonl");
	const kept =
		lineOf(rec(1, "first call words")) + lineOf(rec(2, "second call words"));
	writeFileSync(file, kept, { mode: 0o600 });
	linkSync(file, join(dir, `leads.held.${TOKEN}.${Buffer.byteLength(kept)}`));
	appendFileSync(file, lineOf(URGENT()));
	const temp = join(dir, `leads.rewrite.${TOKEN}.tmp`);
	writeFileSync(temp, kept, { mode: 0o600 });
	renameSync(temp, file);
	writeFileSync(join(dir, "leads.lock"), lock, { mode: 0o600 });
}

const lockOf = (host: string, pid: number) =>
	JSON.stringify({ pid, host, token: TOKEN });

const LOCKS: [string, () => string][] = [
	["same host, a pid that is gone", () => lockOf(hostname(), 999_999)],
	[
		"same host, pid 1 (always alive: a reused pid)",
		() => lockOf(hostname(), 1),
	],
	[
		"another host name (a container)",
		() => lockOf("replay-container-7f3a", 4242),
	],
	["a garbage lock", () => "{not json"],
];

async function importedCallIds(d: TestDeps): Promise<string[]> {
	const { calls } = await import("../../../src/db/schema.js");
	return (await d.db.select().from(calls)).map((c) => c.providerCallId).sort();
}

describe("OP-14 (OR-3): a record held only in a held file is never stranded", () => {
	for (const [label, lock] of LOCKS)
		test(`OP-14a ${label}: the next replay imports the held record`, async () => {
			tmp = spoolDir("w2-13r2-op14a-");
			crashedRewrite(tmp.dir, lock());
			deps = await createTestDeps();
			const report = await replaySpool(new FileLeadSpool(tmp.dir), deps);
			expect(report.failed).toEqual([]);
			expect(await importedCallIds(deps)).toEqual([
				"pc-crash-1",
				"pc-crash-2",
				"pc-crash-3",
			]);
			const call = await callByProviderId(deps.db, "pc-crash-3");
			await expectUrgentOnce(deps.db, call.id);
		});

	for (const [label, lock] of LOCKS)
		test(`OP-14b regression pin, ${label}: once the stale lock is cleared, the fold imports nothing twice and leaves no held file or caller words on disk (catches the fold of leftovers switched off)`, async () => {
			tmp = spoolDir("w2-13r2-op14b-");
			crashedRewrite(tmp.dir, lock());
			deps = await createTestDeps();
			for (let run = 0; run < 2; run++)
				await replaySpool(new FileLeadSpool(tmp.dir), deps);
			// A person clears the stale lock (the runbook's step); every later run may rewrite.
			try {
				unlinkSync(join(tmp.dir, "leads.lock"));
			} catch {
				// A lock the runs broke themselves (provably dead) is already gone.
			}
			for (let run = 0; run < 3; run++) {
				const report = await replaySpool(new FileLeadSpool(tmp.dir), deps);
				expect(report.failed).toEqual([]);
			}
			const all = [
				rec(1, "first call words"),
				rec(2, "second call words"),
				URGENT(),
			];
			for (const record of all) {
				expect(
					await importAudits(deps.db, record.spool_id),
					`one import of ${record.call.provider_call_id}`,
				).toHaveLength(1);
				const call = await callByProviderId(
					deps.db,
					record.call.provider_call_id,
				);
				await expectEachTurnOnce(deps.db, call.id, [record]);
				const titles = (await tasksOfCall(deps.db, call.id))
					.filter((t) => t.kind === "callback")
					.map((t) => t.title);
				expect(titles).toEqual(["Callback (recovered from outage)"]);
			}
			await expectUrgentOnce(
				deps.db,
				(await callByProviderId(deps.db, "pc-crash-3")).id,
			);
			const names = readdirSync(tmp.dir);
			expect(names.filter((n) => n.startsWith("leads.held."))).toEqual([]);
			for (const name of names)
				expect(
					readFileSync(join(tmp.dir, name), "utf8"),
					`no caller words left on disk in ${name}`,
				).not.toContain("gas leak");
			expect(readFileSync(tmp.file, "utf8")).toBe("");
		});

	test("OP-14c the command says why compaction was skipped: the holder's host, its pid and the lock's age, and no caller data", async () => {
		tmp = spoolDir("w2-13r2-op14c-");
		crashedRewrite(tmp.dir, lockOf("replay-container-7f3a", 4242));
		// The lock was taken two days before the injected clock's now.
		const takenAt = new Date(START.getTime() - 2 * 24 * 60 * 60 * 1000);
		utimesSync(join(tmp.dir, "leads.lock"), takenAt, takenAt);
		deps = await createTestDeps();
		const c = capture();
		await runSpoolReplay(["--dir", tmp.dir], { deps, ...c.io });
		const err = c.err.join("");
		const skipped = err
			.split("\n")
			.filter((line) => line.includes("replay-container-7f3a"));
		expect(skipped, "one line names the holder's host").toHaveLength(1);
		const line = skipped[0] ?? "";
		expect(line).toMatch(/\b4242\b/);
		expect(line).toMatch(
			new RegExp(
				[
					String.raw`\b2\s*d(ays?)?\b`,
					String.raw`\b48\s*h(ours?)?\b`,
					String.raw`\b2880\s*m(in(utes?)?)?\b`,
					String.raw`\b172800\s*s(ec(onds?)?)?\b`,
					takenAt.toISOString().replace(/[.]/g, "[.]"),
				].join("|"),
			),
		);
		const output = c.out.join("") + err;
		for (const callerData of [
			"Zorbo",
			"Testcaller",
			"gas leak",
			"call words",
			"4165550123",
		])
			expect(output).not.toContain(callerData);
	});
});
