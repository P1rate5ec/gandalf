/**
 * Nightly jobs: `pnpm nightly <gate|evals>`. Each job runs under the shared machine
 * lock and skips (exit 3) when the Mac is overloaded or the input cannot be trusted.
 *   gate:  the local CI (`pnpm ci:local`). Not `--record`: that writes a tracked file
 *          and refuses a dirty tree. Its result goes under the ignored var/ folder.
 *   evals: the live caller evals under a hard spend cap. Spends real money; needs
 *          NIGHTLY_EVAL_MAX_USD (a positive decimal, at most EVAL_USD_CEILING).
 * A job waits a bounded time for the lock, then gives up and says so.
 * Usage: tsx scripts/nightly.ts <gate|evals> [--max-load-per-cpu <n>]
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const NIGHTLY_LOCK = "/tmp/agent-team-gate.lock";
export const EVAL_USD_CEILING = 10;
export const NIGHTLY_LOCK_WAIT_SECONDS = 2 * 3600;
export const NIGHTLY_GATE_RESULTS = "var/nightly/gate_runs.jsonl";
/** lockf's exit when the wait for the lock ran out (EX_TEMPFAIL). */
const LOCK_TIMEOUT_EXIT = 75;
const LOCKED = ["-k", "-t", String(NIGHTLY_LOCK_WAIT_SECONDS), NIGHTLY_LOCK];

export type GateResult = {
	startedAt: string;
	finishedAt: string;
	exitCode: number;
	reason: string;
};

/** Appends one night's result under var/ and returns the file's path. */
export function appendGateResult(root: string, result: GateResult): string {
	const path = join(root, NIGHTLY_GATE_RESULTS);
	mkdirSync(dirname(path), { recursive: true });
	appendFileSync(path, `${JSON.stringify(result)}\n`);
	return path;
}

/** What a finished lockf run means: its exit code and one line saying so. */
export function nightlyExit(
	job: NightlyJob,
	status: number | null,
): { exitCode: number; line: string } {
	if (status === LOCK_TIMEOUT_EXIT)
		return {
			exitCode: status,
			line: `nightly ${job}: timed out after ${NIGHTLY_LOCK_WAIT_SECONDS}s waiting for the lock ${NIGHTLY_LOCK}`,
		};
	if (status === null)
		return { exitCode: 1, line: `nightly ${job}: ended without an exit code` };
	return { exitCode: status, line: `nightly ${job}: exit ${status}` };
}

export type NightlyJob = "gate" | "evals";

export type NightlyInput = {
	job: NightlyJob;
	load1: number;
	cpus: number;
	maxLoadPerCpu: number;
	env: Readonly<Record<string, string | undefined>>;
};

export type NightlyPlan =
	| { run: true; cmd: string; args: string[]; reason: string }
	| { run: false; exitCode: 3; reason: string };

const BLOCKED_EXIT = 3;
const BUDGET_VAR = "NIGHTLY_EVAL_MAX_USD";
const DEFAULT_MAX_LOAD_PER_CPU = 1.5;

function blocked(reason: string): NightlyPlan {
	return { run: false, exitCode: BLOCKED_EXIT, reason };
}

export function planNightly(input: NightlyInput): NightlyPlan {
	const { job, load1, cpus: cpuCount, maxLoadPerCpu } = input;
	if (
		!Number.isFinite(load1) ||
		load1 < 0 ||
		!Number.isFinite(cpuCount) ||
		cpuCount <= 0 ||
		!Number.isFinite(maxLoadPerCpu) ||
		maxLoadPerCpu <= 0
	)
		return blocked("load cannot be measured; skipping");
	const perCpu = load1 / cpuCount;
	if (perCpu > maxLoadPerCpu)
		return blocked(
			`load per cpu ${perCpu.toFixed(2)} is above the limit ${maxLoadPerCpu}; skipping`,
		);
	const load = `load per cpu ${perCpu.toFixed(2)} within ${maxLoadPerCpu}`;
	if (job === "gate")
		return {
			run: true,
			cmd: "lockf",
			args: [...LOCKED, "pnpm", "ci:local"],
			reason: `${load}; running the local CI`,
		};
	const budget = input.env[BUDGET_VAR];
	if (
		budget === undefined ||
		!/^\d+(\.\d+)?$/.test(budget) ||
		!(Number(budget) > 0) ||
		Number(budget) > EVAL_USD_CEILING
	)
		return blocked(
			`${BUDGET_VAR} must be a positive decimal of at most ${EVAL_USD_CEILING}; skipping`,
		);
	return {
		run: true,
		cmd: "lockf",
		args: [
			...LOCKED,
			"pnpm",
			"eval:callers",
			"--live",
			"--max-usd",
			budget,
			"--repeats",
			"5",
		],
		reason: `${load}; running the live evals under the budget cap`,
	};
}

export function parseArgs(argv: readonly string[]): {
	job: NightlyJob;
	maxLoadPerCpu: number;
} {
	let job: NightlyJob | undefined;
	let maxLoadPerCpu = DEFAULT_MAX_LOAD_PER_CPU;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "gate" || arg === "evals") {
			if (job !== undefined) throw new Error("only one job may be given");
			job = arg;
		} else if (arg === "--max-load-per-cpu") {
			const value = argv[i + 1];
			if (value === undefined || !/^\d+(\.\d+)?$/.test(value))
				throw new Error("--max-load-per-cpu needs a positive number");
			const n = Number(value);
			if (!(n > 0)) throw new Error("--max-load-per-cpu must be positive");
			maxLoadPerCpu = n;
			i++;
		} else throw new Error(`unknown argument: ${String(arg)}`);
	}
	if (job === undefined) throw new Error("job required: gate or evals");
	return { job, maxLoadPerCpu };
}

function main(): void {
	let parsed: ReturnType<typeof parseArgs>;
	try {
		parsed = parseArgs(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`nightly: ${(error as Error).message}\n`);
		process.exit(2);
	}
	const plan = planNightly({
		job: parsed.job,
		load1: loadavg()[0] ?? Number.NaN,
		cpus: cpus().length,
		maxLoadPerCpu: parsed.maxLoadPerCpu,
		env: process.env,
	});
	process.stdout.write(`nightly ${parsed.job}: ${plan.reason}\n`);
	if (!plan.run) process.exit(plan.exitCode);
	const root = resolve(join(dirname(fileURLToPath(import.meta.url)), ".."));
	const startedAt = new Date().toISOString();
	const result = spawnSync(plan.cmd, plan.args, {
		cwd: root,
		stdio: "inherit",
	});
	const outcome = nightlyExit(parsed.job, result.status);
	process.stdout.write(`${outcome.line}\n`);
	if (parsed.job === "gate")
		appendGateResult(root, {
			startedAt,
			finishedAt: new Date().toISOString(),
			exitCode: outcome.exitCode,
			reason: plan.reason,
		});
	process.exit(outcome.exitCode);
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main();
}
