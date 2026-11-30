/**
 * Nightly jobs: `pnpm nightly <gate|evals>`. Each job runs under the shared machine
 * lock and skips (exit 3) when the Mac is overloaded or the input cannot be trusted.
 *   gate:  the recorded local CI (`pnpm ci:local --record`).
 *   evals: the live caller evals under a hard spend cap. Spends real money; needs
 *          NIGHTLY_EVAL_MAX_USD (a positive decimal, at most EVAL_USD_CEILING).
 * Usage: tsx scripts/nightly.ts <gate|evals> [--max-load-per-cpu <n>]
 */
import { spawnSync } from "node:child_process";
import { cpus, loadavg } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const NIGHTLY_LOCK = "/tmp/agent-team-gate.lock";
export const EVAL_USD_CEILING = 10;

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
			args: ["-k", NIGHTLY_LOCK, "pnpm", "ci:local", "--record"],
			reason: `${load}; running the recorded local CI`,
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
			"-k",
			NIGHTLY_LOCK,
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
	const result = spawnSync(plan.cmd, plan.args, { stdio: "inherit" });
	process.exit(result.status ?? 1);
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main();
}
