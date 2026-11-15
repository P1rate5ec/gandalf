import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Runs a real CLI entry point (tsx) with an explicit, minimal environment. */
export const REPO_ROOT = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const TSX_IMPORT = import.meta.resolve("tsx");

function baseEnv(env: Record<string, string>): Record<string, string> {
	return { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env };
}

export interface CliResult {
	status: number | null;
	/** The signal that ended the process: null when it exited by itself. */
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
}

/**
 * A hang guard only, never a performance bound: a CLI that does not exit is killed after
 * this long so the run cannot block forever (spawnSync blocks the test's own timeout). The
 * tests assert the child's own exit status and output; a kill shows up as `signal`.
 */
const HANG_GUARD_MS = 300_000;

export function runCli(
	script: string,
	env: Record<string, string>,
	cwd: string = REPO_ROOT,
): CliResult {
	const result = spawnSync(
		process.execPath,
		["--import", TSX_IMPORT, join(REPO_ROOT, script)],
		{ cwd, env: baseEnv(env), encoding: "utf8", timeout: HANG_GUARD_MS },
	);
	return {
		status: result.status,
		signal: result.signal,
		stdout: result.stdout,
		stderr: result.stderr,
	};
}

/** Starts a long-running CLI; resolves once `marker` appears on stdout, then stops it with SIGTERM. */
export function startCliUntil(
	script: string,
	env: Record<string, string>,
	marker: string,
): Promise<{ started: boolean; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const child: ChildProcess = spawn(
			process.execPath,
			["--import", TSX_IMPORT, join(REPO_ROOT, script)],
			{ cwd: REPO_ROOT, env: baseEnv(env) },
		);
		let stdout = "";
		let stderr = "";
		let settled = false;
		const finish = (started: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.kill("SIGTERM");
			child.once("exit", () => resolve({ started, stdout, stderr }));
		};
		const timer = setTimeout(() => finish(false), 45_000);
		child.stdout?.on("data", (d) => {
			stdout += String(d);
			if (stdout.includes(marker)) finish(true);
		});
		child.stderr?.on("data", (d) => {
			stderr += String(d);
		});
		child.once("exit", () => finish(false));
	});
}

export const STACK_LINE = /^\s+at /m;
