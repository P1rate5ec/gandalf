import { spawn } from "node:child_process";
import type { ShellResult } from "./port.js";

/** Runs one process in its own group: no input, capped output, and the group dies with it. */

const MAX_OUTPUT = 30_000;
const DRAIN_MS = 500;

export interface ProcessSpec {
	readonly file: string;
	readonly args: readonly string[];
	readonly cwd: string;
	/** The whole environment. Nothing is inherited. */
	readonly env: Readonly<Record<string, string>>;
	readonly timeout_ms: number;
}

export function runProcess(
	spec: ProcessSpec,
	signal: AbortSignal,
	onEnd?: () => Promise<void>,
): Promise<ShellResult> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			resolve(blank({ stopped: true }));
			return;
		}
		const child = spawn(spec.file, [...spec.args], {
			cwd: spec.cwd,
			env: { ...spec.env },
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let timed_out = false;
		let stopped = false;
		let truncated = false;
		const out = { stdout: "", stderr: "" };
		const take = (which: "stdout" | "stderr") => (chunk: Buffer) => {
			const room = MAX_OUTPUT - out[which].length;
			if (room <= 0) {
				truncated = true;
				return;
			}
			const text = chunk.toString("utf8");
			if (text.length > room) truncated = true;
			out[which] += text.slice(0, room);
		};
		child.stdout.on("data", take("stdout"));
		child.stderr.on("data", take("stderr"));
		const killGroup = () => {
			if (child.pid === undefined) return;
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				// Already gone.
			}
		};
		const timer = setTimeout(() => {
			timed_out = true;
			killGroup();
		}, spec.timeout_ms);
		const stop = () => {
			stopped = true;
			killGroup();
		};
		signal.addEventListener("abort", stop, { once: true });
		let settled = false;
		const settle = (exit_code: number | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal.removeEventListener("abort", stop);
			child.stdout.destroy();
			child.stderr.destroy();
			const result = { exit_code, ...out, truncated, timed_out, stopped };
			if (onEnd === undefined) resolve(result);
			else onEnd().then(() => resolve(result), reject);
		};
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal.removeEventListener("abort", stop);
			reject(error);
		});
		child.on("exit", (exit_code) => {
			// What it left running goes too, then what it wrote is drained.
			killGroup();
			setTimeout(() => settle(exit_code), DRAIN_MS).unref();
		});
		child.on("close", (exit_code) => settle(exit_code));
	});
}

const blank = (over: Partial<ShellResult>): ShellResult => ({
	exit_code: null,
	stdout: "",
	stderr: "",
	truncated: false,
	timed_out: false,
	stopped: false,
	...over,
});
