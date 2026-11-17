// Sweep SB-1: what the brain command says about its spool directory's start-up lock. The command
// only calls the adapter (src/adapters/spool/start_lock.ts) and reports:
// - refused: ONE fixed line on stderr per reason, naming the directory's role (the spool
//   directory's start-up lock), with no detail of another process beyond its pid and host, and
//   saying what the operator must do; nothing is logged; no lock is returned (the caller exits
//   non-zero before it listens);
// - taken over from a provably dead holder: ONE log line (event and the old pid only);
// - taken: nothing said.
// A host name read from the lock file is someone else's text: it cannot add a line or a control
// character to the refusal.
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { describe, expect, test } from "vitest";
import type {
	SpoolStartLock,
	SpoolStartLockResult,
} from "../../../src/adapters/spool/start_lock.js";
import {
	spoolStartLockRefusal,
	takeBrainSpoolLock,
} from "../../../src/cli/brain_spool_lock.js";

const LOCK: SpoolStartLock = {
	path: "/nowhere/brain.lock",
	token: "44444444-4444-4444-8444-444444444444",
	release: async () => {},
};

function run(result: SpoolStartLockResult) {
	const err: string[] = [];
	const logged: { obj: Record<string, unknown>; msg: string | undefined }[] =
		[];
	const io = {
		stderr: (text: string) => {
			err.push(text);
		},
		logger: {
			warn: (obj: Record<string, unknown>, msg?: string) => {
				logged.push({ obj, msg });
			},
		},
	};
	return {
		err,
		logged,
		taken: takeBrainSpoolLock({ takeStartLock: async () => result }, io),
	};
}

describe("SB-1 the brain's report of its spool directory's start-up lock", () => {
	test("SB-1 taken: the lock is returned; nothing is written or logged", async () => {
		const r = run({ status: "held", lock: LOCK });
		expect(await r.taken).toBe(LOCK);
		expect(r.err).toEqual([]);
		expect(r.logged).toEqual([]);
	});

	test("SB-1 taken over from a dead holder: the lock is returned and exactly one log line says so (event and old pid only)", async () => {
		const r = run({ status: "held", lock: LOCK, took_over: { pid: 4242 } });
		expect(await r.taken).toBe(LOCK);
		expect(r.err).toEqual([]);
		expect(r.logged).toHaveLength(1);
		expect(r.logged[0]?.obj).toEqual({
			event: "spool_start_lock_taken_over",
			previous_pid: 4242,
		});
	});

	test.each([
		[
			"live",
			{
				status: "refused",
				reason: "live",
				holder: { pid: 4242, host: "box-1" },
			},
			// Fix round 1 (B4, B5): the pid may be another process; the host is not printed.
			"brain: refusing to start. The spool directory's start-up lock (brain.lock) names pid 4242, a process on this host: a brain holds it, or that pid was reused by another process. Check that pid 4242 is a brain before stopping it; if it is not a brain, remove brain.lock from the spool directory. Two brains must never share one spool directory (give a second brain a spool directory of its own: SPOOL_DIR).\n",
		],
		[
			"unprovable",
			{
				status: "refused",
				reason: "unprovable",
				holder: { pid: 4242, host: "box-2" },
			},
			"brain: refusing to start. The spool directory's start-up lock is held by pid 4242 on host box-2, which cannot be proven stopped from here (another host or pid namespace). Check that no brain uses this spool directory there, then remove brain.lock from the spool directory.\n",
		],
		[
			"unreadable",
			{ status: "refused", reason: "unreadable" },
			"brain: refusing to start. The spool directory's start-up lock (brain.lock) cannot be read, so its holder cannot be proven stopped. Check that no brain uses this spool directory, then remove brain.lock from the spool directory.\n",
		],
		[
			"symlink",
			{ status: "refused", reason: "symlink" },
			"brain: refusing to start. The spool directory's start-up lock (brain.lock) is a symbolic link, which is never followed. Check that no brain uses this spool directory, then remove the link.\n",
		],
	] as const)(
		"SB-1 refused (%s): no lock; one fixed line on stderr; nothing logged",
		async (_reason, result, line) => {
			const r = run(result as SpoolStartLockResult);
			expect(await r.taken).toBeUndefined();
			expect(r.err).toEqual([line]);
			expect(r.logged).toEqual([]);
		},
	);

	test("SB-1 a host name from the lock file cannot add a line or control characters to the refusal", () => {
		// Fix round 1 (B5): the host is printed only for another host, so this case is unprovable.
		const line = spoolStartLockRefusal({
			status: "refused",
			reason: "unprovable",
			holder: { pid: 7, host: "evil\nbrain: started\u001b[2J" },
		});
		expect(line.endsWith("\n")).toBe(true);
		const controls = [...line.slice(0, -1)].filter((c) => {
			const code = c.charCodeAt(0);
			return code < 0x20 || code === 0x7f;
		});
		expect(controls).toEqual([]);
		expect(line).toContain("pid 7 on host evil?brain:?started?[2J");
	});

	test("SB-1 a very long host name is cut to 64 characters", () => {
		const line = spoolStartLockRefusal({
			status: "refused",
			reason: "unprovable",
			holder: { pid: 7, host: "h".repeat(500) },
		});
		expect(line).toContain(`on host ${"h".repeat(64)},`);
		expect(line).not.toContain("h".repeat(65));
	});
});

describe("SB-1 r1 B4 and B5 the refusal lines never send the operator after the wrong process, and print a host only when it is another host", () => {
	test("SB-1 r1 B5 live: the host is never printed (it is this host, and its name can carry a person's name)", () => {
		for (const host of [hostname(), "Someones-MacBook-Pro.local"]) {
			const line = spoolStartLockRefusal({
				status: "refused",
				reason: "live",
				holder: { pid: 4242, host },
			});
			expect(line).not.toContain(host);
			expect(line).not.toContain("on host");
		}
	});

	test("SB-1 r1 B4 live: the line says the pid may not be a brain, to check it before stopping it, and what to do when it is not", () => {
		const line = spoolStartLockRefusal({
			status: "refused",
			reason: "live",
			holder: { pid: 4242, host: hostname() },
		});
		expect(line).toContain("or that pid was reused by another process");
		expect(line).toContain("Check that pid 4242 is a brain before stopping it");
		expect(line).toContain(
			"if it is not a brain, remove brain.lock from the spool directory",
		);
		expect(line).not.toMatch(/Another brain process|Stop that process/);
	});

	test("SB-1 r1 B5 unprovable on this very host (another pid namespace): the host is not printed", () => {
		const line = spoolStartLockRefusal({
			status: "refused",
			reason: "unprovable",
			holder: { pid: 4242, host: hostname() },
		});
		expect(line).toBe(
			"brain: refusing to start. The spool directory's start-up lock is held by pid 4242 in another pid namespace on this host, which cannot be proven stopped from here. Check that no brain uses this spool directory there, then remove brain.lock from the spool directory.\n",
		);
		expect(line).not.toContain(hostname());
	});
});

// `pnpm brain` itself cannot be started here (a live brain needs a real model provider's
// credentials, which no agent supplies), so its wiring is pinned on its source text: the lock is
// taken after the spool's own start-up check and before the database opens and the app listens;
// a refusal exits 1; the app gets the lock (released on its close path); a failed start
// releases it.
describe("SB-1 pnpm brain takes the lock before it opens anything and hands it to the app", () => {
	const source = readFileSync(
		new URL("../../../src/cli/brain_server.ts", import.meta.url),
		"utf8",
	);
	test("SB-1 order: spool check, then the lock, then the database, then listen", () => {
		const at = (needle: string) => {
			const index = source.indexOf(needle);
			expect(index, needle).toBeGreaterThan(-1);
			return index;
		};
		const check = at("spool.startupProblem()");
		const lock = at("takeBrainSpoolLock(spool,");
		const database = at("openDatabase(process.env, { logger })");
		const listen = at("started.listen(");
		expect(check).toBeLessThan(lock);
		expect(lock).toBeLessThan(database);
		expect(database).toBeLessThan(listen);
	});
	test("SB-1 a refusal exits 1 before anything else; the app is given the lock; a failed start releases it", () => {
		expect(source).toMatch(
			/if \(spoolLock === undefined\) \{\s*process\.exitCode = 1;\s*return;\s*\}/,
		);
		expect(source).toMatch(/spool_lock: spoolLock\b/);
		// Fix round 1 (B2): the failed start's release also waits for this process's last spool
		// write (bounded), and keeps the lock when that bound passes.
		expect(source).toMatch(
			/catch \(error\) \{(?:\s*\/\/[^\n]*)*\s*await releaseAfterLastWrite\(\{ spool, spool_lock: spoolLock \}, logger\);\s*throw error;/,
		);
	});
});
