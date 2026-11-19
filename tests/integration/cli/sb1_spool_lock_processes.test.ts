// Sweep SB-1, with real processes: a second brain on one spool directory refuses to start, and
// the lock outlives neither a clean close nor (by take-over) a crash.
//
// Each brain is a child process (sb1_brain_child.ts) that does with its spool directory what
// `pnpm brain` does, then builds the real brain app and listens. Children are held by their
// ChildProcess handles; the crash is SIGKILL sent to that child's own pid. Never a signal by name
// or pattern. Ordering is by conditions (a line printed, an exit seen); the per-test timeout is a
// hang guard only.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { START_LOCK_FILE } from "../../../src/adapters/spool/start_lock.js";
import { REPO_ROOT } from "./run_cli.js";

const TSX_IMPORT = import.meta.resolve("tsx");
// Hang guard only (no test asserts on time): up to three brains start in turn, each loading tsx
// and migrating its own database, so on a saturated machine one test can need minutes. It is the
// CLI tests' per-child guard (run_cli.ts, 300 s) once per brain. A run at load 136 timed out at
// the default 90 s with every condition still pending, which is load, not a defect of the lock.
const HANG_GUARD_MS = 3 * 300_000;
const CHILD = new URL("./sb1_brain_child.ts", import.meta.url).pathname;

interface Brain {
	child: ChildProcess;
	stdout: string;
	stderr: string;
	/** Resolves with the exit code and signal once the process has exited. */
	exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
	/** Resolves true once it printed `listening`, false if it exited first. */
	listening: Promise<boolean>;
}

const brains: Brain[] = [];
let dir: string | undefined;

afterEach(async () => {
	for (const brain of brains.splice(0)) {
		if (brain.child.exitCode === null && brain.child.signalCode === null) {
			brain.child.kill("SIGKILL"); // this child's own pid only
			await brain.exited;
		}
	}
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

function startBrain(directory: string): Brain {
	const child = spawn(
		process.execPath,
		["--import", TSX_IMPORT, CHILD, directory],
		{
			cwd: REPO_ROOT,
			env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
			stdio: ["pipe", "pipe", "pipe"],
		},
	);
	const brain: Brain = {
		child,
		stdout: "",
		stderr: "",
		exited: new Promise((resolve) => {
			child.once("exit", (code, signal) => resolve({ code, signal }));
		}),
		listening: Promise.resolve(false),
	};
	brain.listening = new Promise((resolve) => {
		child.stdout?.on("data", (d) => {
			brain.stdout += String(d);
			if (brain.stdout.includes("listening\n")) resolve(true);
		});
		child.once("exit", () => resolve(false));
	});
	child.stderr?.on("data", (d) => {
		brain.stderr += String(d);
	});
	brains.push(brain);
	return brain;
}

/** Asks a listening brain to close cleanly; resolves with how it exited. */
async function closeBrain(brain: Brain) {
	brain.child.stdin?.end("close\n");
	return brain.exited;
}

function takeOverLines(brain: Brain): Record<string, unknown>[] {
	return brain.stdout
		.split("\n")
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.filter((entry) => entry.event === "spool_start_lock_taken_over");
}

describe("SB-1 two brain processes on one spool directory", () => {
	test(
		"SB-1 the second brain refuses to start (one line, exit 1, never listens); after the first closes cleanly, a third starts",
		async () => {
			dir = mkdtempSync(join(tmpdir(), "sb1-two-brains-"));
			const first = startBrain(dir);
			expect(await first.listening, first.stderr).toBe(true);
			const lockPath = join(dir, START_LOCK_FILE);
			expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(
				first.child.pid,
			);

			const second = startBrain(dir);
			expect(await second.listening).toBe(false);
			expect(await second.exited).toEqual({ code: 1, signal: null });
			expect(second.stdout).not.toContain("listening");
			const lines = second.stderr.split("\n").filter((l) => l !== "");
			expect(lines).toHaveLength(1);
			expect(lines[0]).toMatch(
				new RegExp(
					// Fix round 1 (B4, B5): the pid may be another process; no host is printed.
					`^brain: refusing to start\\. The spool directory's start-up lock \\(brain\\.lock\\) names pid ${first.child.pid}, a process on this host: a brain holds it, or that pid was reused by another process\\. Check that pid ${first.child.pid} is a brain before stopping it`,
				),
			);
			// The refused brain left the first one's lock alone.
			expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(
				first.child.pid,
			);

			// A clean close releases the lock, and the process then exits on its own.
			expect(await closeBrain(first)).toEqual({ code: 0, signal: null });
			expect(existsSync(lockPath)).toBe(false);

			const third = startBrain(dir);
			expect(await third.listening, third.stderr).toBe(true);
			expect(takeOverLines(third)).toEqual([]);
			expect(await closeBrain(third)).toEqual({ code: 0, signal: null });
			expect(existsSync(lockPath)).toBe(false);
		},
		HANG_GUARD_MS,
	);

	test(
		"SB-1 a crashed holder (SIGKILL to its pid) leaves its lock; the next brain takes it over with one log line naming the old pid",
		async () => {
			dir = mkdtempSync(join(tmpdir(), "sb1-crashed-brain-"));
			const crashed = startBrain(dir);
			expect(await crashed.listening, crashed.stderr).toBe(true);
			const crashedPid = crashed.child.pid;
			crashed.child.kill("SIGKILL"); // this child's own pid only
			expect(await crashed.exited).toEqual({ code: null, signal: "SIGKILL" });
			const lockPath = join(dir, START_LOCK_FILE);
			expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(crashedPid);

			const next = startBrain(dir);
			expect(await next.listening, next.stderr).toBe(true);
			const taken = takeOverLines(next);
			expect(taken).toHaveLength(1);
			expect(taken[0]?.previous_pid).toBe(crashedPid);
			expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(
				next.child.pid,
			);
			expect(await closeBrain(next)).toEqual({ code: 0, signal: null });
			expect(existsSync(lockPath)).toBe(false);
		},
		HANG_GUARD_MS,
	);
});
