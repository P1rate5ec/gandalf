import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import {
	errorAction,
	type FakePgServer,
	OK,
	startFakePgServer,
} from "../../support/fake_pg_server.js";

/**
 * DR2-1 (D-031, fix round 2): a failed command exits promptly, with code 1, even with a
 * database handle still open; `runCli` flushes stderr and exits. A programming error also
 * prints its stack frames (file and line only, never the message line); a database error
 * stays one line.
 *
 * Promptness is shown by polling, not by a tight wall-clock bound: once the child has
 * printed its failure line it must be gone within EXIT_POLL_MS, far below the 10 s an idle
 * pooled connection would otherwise keep it alive.
 */

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CHILD = fileURLToPath(
	new URL("../../support/cli_linger_child.ts", import.meta.url),
);
const PLANT = "+15550006666";
const EXIT_POLL_MS = 5_000;
const LINE_POLL_MS = 60_000;
const TEST = { timeout: 120_000 };
/** A frame reduced to its location: `    at /path/file.ts:12:34`. */
const FRAME = /^ {4}at \S+:\d+:\d+$/;

let fake: FakePgServer | undefined;
let child: ChildProcess | undefined;

afterEach(async () => {
	child?.kill("SIGKILL");
	child = undefined;
	await fake?.close();
	fake = undefined;
});

async function poll(condition: () => boolean, ms: number): Promise<boolean> {
	const until = Date.now() + ms;
	while (Date.now() < until) {
		if (condition()) return true;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return condition();
}

async function runLinger(scenario: string) {
	fake = await startFakePgServer({
		respond: (s) =>
			s.includes("fail_me")
				? errorAction("23505", "ERROR", { detail: PLANT })
				: OK,
	});
	const spawned = spawn(
		process.execPath,
		["--import", "tsx", CHILD, scenario, String(fake.port), PLANT],
		{
			cwd: ROOT,
			env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	child = spawned;
	let out = "";
	let stderr = "";
	let code: number | null | undefined;
	spawned.stdout?.on("data", (c) => {
		out += String(c);
	});
	spawned.stderr?.on("data", (c) => {
		stderr += String(c);
		out += String(c);
	});
	spawned.on("exit", (c) => {
		code = c;
	});
	const printed = await poll(
		() => stderr.includes("linger: failed:"),
		LINE_POLL_MS,
	);
	const exited = await poll(() => code !== undefined, EXIT_POLL_MS);
	return { printed, exited, code, out, stderr };
}

describe("DR2-1 a failed command exits promptly with code 1", () => {
	test(
		"DR2-1 a programming error with a database handle open: exits, prints the frames, never the message",
		TEST,
		async () => {
			const result = await runLinger("plain");
			expect(result.printed).toBe(true);
			expect(result.exited).toBe(true);
			expect(result.code).toBe(1);
			expect(result.out).not.toContain(PLANT);
			expect(result.out).not.toContain("EADDRINUSE");
			const lines = result.stderr.trimEnd().split("\n");
			expect(lines[0]).toBe("linger: failed: Error");
			const frames = lines.slice(1);
			expect(frames.length).toBeGreaterThan(0);
			for (const frame of frames) expect(frame).toMatch(FRAME);
			expect(frames.some((f) => f.includes("cli_linger_child.ts"))).toBe(true);
		},
	);

	test(
		"DR2-1 a TypeError: class and frames, not the runtime's message",
		TEST,
		async () => {
			const result = await runLinger("typeerror");
			expect(result.exited).toBe(true);
			expect(result.code).toBe(1);
			const lines = result.stderr.trimEnd().split("\n");
			expect(lines[0]).toBe("linger: failed: TypeError");
			expect(result.out).not.toContain("Cannot read");
			expect(lines.length).toBeGreaterThan(1);
			for (const frame of lines.slice(1)) expect(frame).toMatch(FRAME);
		},
	);

	test(
		"DR2-1 a database error: one line, no frames, no value",
		TEST,
		async () => {
			const result = await runLinger("database");
			expect(result.exited).toBe(true);
			expect(result.code).toBe(1);
			expect(result.stderr).toBe("linger: failed: DrizzleQueryError (23505)\n");
			expect(result.out).not.toContain(PLANT);
		},
	);
});
