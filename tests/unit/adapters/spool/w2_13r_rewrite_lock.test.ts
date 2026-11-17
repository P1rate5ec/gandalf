// Rebuild of task 13c (D-024, D-053), OP-3: a resolved (fsync'd) append is never lost to a
// rewrite (compaction or purge) by another process, and the rewrite lock is never broken because
// it is old while its holder is alive.
//
// - OP-3a (R13B-2): a rewriter is held at its commit point (the rename that replaces or moves
//   leads.jsonl, after every check it makes); the brain, another adapter instance, appends an
//   urgent record and the append resolves; the rewriter then finishes. The record must still be
//   in the spool. Today the rename discards it. An append never waits on a rewriter: a live
//   call's spool write must not hang behind a stalled command-line rewrite (so this seam cannot
//   deadlock a correct design).
// - OP-3b (R13C-1): rewriter A is a real second process, held at its commit point and alive. The
//   lock is made to look old: this process's clock is moved two days ahead and every file in
//   the spool directory gets a modification time two days back. Rewriter B must not rewrite the
//   file (no rename of leads.jsonl) and must return; it does not wait for A (a rewriter that meets
//   a live holder skips, as compaction already skips when the file changed). Then the brain
//   appends; then A finishes. The brain's record must survive. Today nothing locks at all.
// - OP-3c (liveness pin, passes today): a lock left by a rewriter that was killed (provably dead,
//   same host) does not block compaction for good.
//
// The commit point is intercepted on node:fs/promises `rename` (a pass-through spy here; a patched
// builtin in the child process, w2_13r_stalled_rewriter.ts).
import { type ChildProcess, spawn } from "node:child_process";
import { readdirSync, utimesSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FileLeadSpool } from "../../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";
import {
	linesOf,
	spoolDir,
} from "../../../integration/services/w2_13r_support.js";

vi.mock("node:fs/promises", async (importActual) => {
	const actual = await importActual<typeof FsPromises>();
	return { ...actual, rename: vi.fn(actual.rename) };
});

const TSX_IMPORT = import.meta.resolve("tsx");
const CHILD = new URL("./w2_13r_stalled_rewriter.ts", import.meta.url).pathname;
const TWO_DAYS_MS = 2 * 86_400_000;

let serial = 0;
/** A fixed-shape id, numbered in order (deterministic). */
function nextId(): string {
	serial++;
	return `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
}

function record(text: string, extra: Partial<SpoolRecord> = {}): SpoolRecord {
	const spool_id = nextId();
	return {
		spool_id,
		recorded_at: "2030-01-07T15:00:00.000Z",
		call: {
			provider: "testvoice",
			provider_call_id: `pc-${spool_id.slice(-4)}`,
			from_e164: "+14165550123",
			to_e164: null,
		},
		captured: { name: "Zorbo Testcaller" },
		turns: [{ role: "caller", text }],
		reason: "database_unavailable",
		...extra,
	};
}

let tmp: ReturnType<typeof spoolDir>;
let child: ChildProcess | undefined;
beforeEach(() => {
	tmp = spoolDir("w2-13r-lock-");
});
afterEach(() => {
	vi.useRealTimers();
	vi.mocked(rename).mockReset();
	if (child !== undefined && child.exitCode === null) child.kill("SIGKILL");
	child = undefined;
	tmp.remove();
});

const touchesSpool = (path: unknown): boolean =>
	String(path).endsWith("leads.jsonl");

/** Renames of leads.jsonl (replace or move) made in this process since the call. */
function spoolRenames(): () => number {
	const before = vi
		.mocked(rename)
		.mock.calls.filter(
			([from, to]) => touchesSpool(from) || touchesSpool(to),
		).length;
	return () =>
		vi
			.mocked(rename)
			.mock.calls.filter(([from, to]) => touchesSpool(from) || touchesSpool(to))
			.length - before;
}

/** The next rename of leads.jsonl in this process first runs `inside` to completion. */
function holdNextSpoolRename(inside: () => Promise<void>): { fired: boolean } {
	const state = { fired: false };
	const actual = vi.mocked(rename).getMockImplementation();
	vi.mocked(rename).mockImplementation((async (from: unknown, to: unknown) => {
		if (!state.fired && (touchesSpool(from) || touchesSpool(to))) {
			state.fired = true;
			await inside();
		}
		return (actual as (a: unknown, b: unknown) => Promise<void>)(from, to);
	}) as typeof rename);
	return state;
}

/** A fresh adapter's view: the ids it hands out, and whether any line is corrupt. */
async function freshView() {
	const pending = await new FileLeadSpool(tmp.dir).readPending();
	return {
		ids: pending.records.map((r) => r.spool_id),
		corrupt: pending.corrupt_lines.length,
	};
}

/** Starts the stalled rewriter (A) on the directory; resolves once it holds its rename. */
function startStalledRewriter(markId: string): Promise<ChildProcess> {
	return new Promise((resolve, reject) => {
		const proc = spawn(
			process.execPath,
			["--import", TSX_IMPORT, CHILD, tmp.dir, markId],
			{
				env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
				stdio: ["pipe", "pipe", "pipe"],
			},
		);
		let out = "";
		let err = "";
		proc.stdout?.on("data", (chunk: Buffer) => {
			out += chunk.toString();
			if (out.includes("STALLED")) resolve(proc);
		});
		proc.stderr?.on("data", (chunk: Buffer) => {
			err += chunk.toString();
		});
		proc.on("exit", (code) => {
			if (!out.includes("STALLED"))
				reject(
					new Error(
						`rewriter exited (${code}) before stalling: ${err.slice(0, 500)}`,
					),
				);
		});
	});
}

function exitOf(proc: ChildProcess): Promise<number | null> {
	if (proc.exitCode !== null) return Promise.resolve(proc.exitCode);
	return new Promise((resolve) => proc.on("exit", (code) => resolve(code)));
}

/** Every file in the spool directory looks two days old. */
function ageEveryFile(): void {
	const old = new Date(Date.now() - TWO_DAYS_MS);
	for (const name of readdirSync(tmp.dir)) {
		try {
			utimesSync(join(tmp.dir, name), old, old);
		} catch {
			// a file the stalled process removed meanwhile
		}
	}
}

describe("OP-3: a resolved append survives a rewrite by another process", () => {
	test.each(["compact", "purge"] as const)(
		"OP-3a (R13B-2, %s): an urgent append that resolves while the rewriter is at its commit point is still in the spool afterwards",
		async (kind) => {
			const writer = new FileLeadSpool(tmp.dir);
			const replayed = record("an imported record");
			await writer.append(replayed);
			const rewriter = new FileLeadSpool(tmp.dir);
			await rewriter.readPending();
			await rewriter.markReplayed([replayed.spool_id]);
			const brain = new FileLeadSpool(tmp.dir);
			const urgent = record("there is smoke coming from the panel", {
				urgent: true,
			});
			let resolved = false;
			const held = holdNextSpoolRename(async () => {
				await brain.append(urgent);
				resolved = true;
			});
			if (kind === "compact") await rewriter.compact();
			else
				await rewriter.purgeOlderThan(new Date("2031-01-01T00:00:00.000Z"), {
					dry_run: false,
				});
			// The path ran: the rewrite reached its commit point and the append resolved there.
			expect(held.fired).toBe(true);
			expect(resolved).toBe(true);
			const view = await freshView();
			expect(view.ids, "the resolved urgent append is in the spool").toContain(
				urgent.spool_id,
			);
			expect(view.corrupt).toBe(0);
			expect(view.ids).not.toContain(replayed.spool_id);
		},
	);

	test("OP-3b (R13C-1): a lock that looks old is not broken while its holder (another process) is alive; the brain's append made meanwhile survives", async () => {
		const writer = new FileLeadSpool(tmp.dir);
		const replayed = record("an imported record");
		await writer.append(replayed);
		child = await startStalledRewriter(replayed.spool_id);
		// A is alive, inside its rewrite, past its checks. Make its lock look old.
		vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
		vi.setSystemTime(new Date(Date.now() + TWO_DAYS_MS));
		ageEveryFile();
		const b = new FileLeadSpool(tmp.dir);
		await b.readPending();
		await b.markReplayed([replayed.spool_id]);
		const renamedByB = spoolRenames();
		const result = await b.compact();
		expect(
			renamedByB(),
			"rewriter B replaced the spool file while A held the lock",
		).toBe(0);
		expect(result.removed).toBe(0);
		vi.useRealTimers();
		// The brain appends while A is still held; then A finishes.
		const urgent = record("there is smoke coming from the panel", {
			urgent: true,
		});
		await new FileLeadSpool(tmp.dir).append(urgent);
		child.stdin?.write("go\n");
		expect(await exitOf(child)).toBe(0);
		const view = await freshView();
		expect(view.ids, "the brain's resolved append survived").toContain(
			urgent.spool_id,
		);
		expect(view.corrupt).toBe(0);
	});

	test("OP-3c (liveness pin): a rewriter killed inside its rewrite does not block compaction for good", async () => {
		const writer = new FileLeadSpool(tmp.dir);
		const replayed = record("an imported record");
		const kept = record("a record never imported");
		await writer.append(replayed);
		await writer.append(kept);
		child = await startStalledRewriter(replayed.spool_id);
		child.kill("SIGKILL");
		await exitOf(child);
		let removed = 0;
		for (let attempt = 0; attempt < 2 && removed === 0; attempt++) {
			const rewriter = new FileLeadSpool(tmp.dir);
			await rewriter.readPending();
			await rewriter.markReplayed([replayed.spool_id]);
			removed = (await rewriter.compact()).removed;
		}
		expect(removed).toBe(1);
		expect(linesOf(tmp.file).some((l) => l.includes(replayed.spool_id))).toBe(
			false,
		);
		const view = await freshView();
		expect(view.ids).toEqual([kept.spool_id]);
		expect(view.corrupt).toBe(0);
	});
});
