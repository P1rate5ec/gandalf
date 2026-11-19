// Sweep SB-1, fix round 1, B8 (review SBR-8): the rewrite lock's proof of a dead holder stays
// pid-only, as before this lane. It never writes a start marker, and one found in a `leads.lock`
// (only a hand-made or hostile file has one) is ignored: a live pid is never broken.
//
// This machine has no start markers (Linux only), so the system's start-marker reader is replaced
// here by one that reports a DIFFERENT marker for every pid, which is what Linux would report for
// a reused pid. The start-up lock honours it; the rewrite lock must not.
import { randomUUID } from "node:crypto";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("../../../../src/adapters/spool/lock_file.js", async (original) => {
	const real =
		await original<
			typeof import("../../../../src/adapters/spool/lock_file.js")
		>();
	const differs = (): string => "boot-now:other-process";
	return {
		...real,
		processStartMarker: differs,
		provablyDead: (
			holder: Parameters<typeof real.provablyDead>[0],
			markerOf: Parameters<typeof real.provablyDead>[1] = differs,
		) => real.provablyDead(holder, markerOf),
	};
});

const { acquireRewriteLock, releaseRewriteLock } = await import(
	"../../../../src/adapters/spool/rewrite_lock.js"
);

function thisNamespace(): string | undefined {
	if (process.platform !== "linux") return undefined;
	try {
		return readlinkSync("/proc/self/ns/pid");
	} catch {
		return undefined;
	}
}

let dir: string | undefined;
afterEach(() => {
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

describe("SB-1 r1 B8 the rewrite lock ignores a start marker", () => {
	test("SB-1 r1 B8 a leads.lock with a start marker that differs from its live pid's current one is NOT broken: the rewriter skips; the lock is unchanged", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-rewrite-"));
		const ns = thisNamespace();
		const content = JSON.stringify({
			pid: 1,
			host: hostname(),
			token: randomUUID(),
			start_marker: "boot-then:1",
			...(ns !== undefined ? { pid_namespace: ns } : {}),
		});
		writeFileSync(join(dir, "leads.lock"), content, { mode: 0o600 });
		const lock = await acquireRewriteLock(dir);
		if (lock !== undefined) await releaseRewriteLock(lock);
		expect(lock).toBeUndefined();
		expect(readFileSync(join(dir, "leads.lock"), "utf8")).toBe(content);
		expect(readdirSync(dir)).toEqual(["leads.lock"]);
	});
});
