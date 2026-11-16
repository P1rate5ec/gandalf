/**
 * `pnpm eval:callers`: the simulated-caller evaluation harness (design note
 * docs/superpowers/specs/2026-11-15-eval-harness.md). A caller converses with the real
 * receptionist brain; each run is graded first by code (database end state and hard rules),
 * then by a rubric judge; every scenario runs N times and is reported as rates.
 *
 * Usage: tsx src/cli/eval_callers.ts [--repeats N] [--seed S] [--scenario NAME]...
 *          [--scenarios-dir DIR] [--out DIR] [--min-pass-rate X] [--min-judge-rate X]
 *        tsx src/cli/eval_callers.ts --calibrate [--min-agreement X]
 *        tsx src/cli/eval_callers.ts --live ...
 *
 * Without --live every model role is a deterministic stand-in (scripted caller, the scenario's
 * scripted receptionist model, a rule judge): that proves the wiring, never a model's behaviour.
 * --live needs a receptionist, a caller and a judge provider; none of the latter two exists yet,
 * so it prints BLOCKED and exits 3.
 *
 * Exit: 0 thresholds hold; 1 a threshold failed; 2 usage or scenario error; 3 BLOCKED.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadCalibration, measureAgreement } from "../evals/calibration.js";
import { loadDemoBusiness } from "../evals/demo_business.js";
import { type HarnessOptions, runHarness } from "../evals/harness.js";
import { resolveLiveEvalProviders } from "../evals/live.js";
import type { JudgeModel } from "../evals/ports.js";
import { writeReport } from "../evals/report.js";
import { loadRubric } from "../evals/rubric.js";
import { loadScenarios, type Scenario } from "../evals/scenario_schema.js";
import { ScriptedCaller } from "../evals/scripted_caller.js";
import { ScriptedJudge } from "../evals/scripted_judge.js";
import { resolveLiveModel } from "./live_model.js";
import { isDirectRun } from "./open_database.js";

const repoPath = (path: string): string =>
	fileURLToPath(new URL(`../../${path}`, import.meta.url));

const DEFAULT_SCENARIOS_DIR = repoPath("evals/scenarios");
const DEFAULT_OUT_DIR = repoPath("var/evals");
const RUBRIC_PATH = repoPath("evals/rubric.yaml");
const CALIBRATION_PATH = repoPath("evals/calibration/judge_labels.yaml");
const DEFAULT_REPEATS = 3;
const DEFAULT_SEED = 1;
const DEFAULT_MIN_AGREEMENT = 0.8;
/** The BLOCKED convention of `pnpm test:pg` (src/cli/run_pg_tests.ts). */
const BLOCKED_EXIT = 3;

const USAGE =
	"usage: tsx src/cli/eval_callers.ts [--live] [--repeats N] [--seed S] [--scenario NAME]... [--scenarios-dir DIR] [--out DIR] [--min-pass-rate X] [--min-judge-rate X] | --calibrate [--min-agreement X]\n";

export interface EvalCallersContext {
	argv: readonly string[];
	/** The process environment, used only to resolve live providers. */
	env: Readonly<Record<string, string | undefined>>;
	stdout(text: string): void;
	stderr(text: string): void;
	now?: () => Date;
}

class UsageError extends Error {}

function number(
	value: string | undefined,
	name: string,
	fallback: number,
	check: (n: number) => boolean,
): number {
	if (value === undefined) return fallback;
	const n = Number(value);
	if (value.trim() === "" || !Number.isFinite(n) || !check(n))
		throw new UsageError(`--${name} has an invalid value`);
	return n;
}

const isRate = (n: number): boolean => n >= 0 && n <= 1;

function parse(argv: readonly string[]) {
	const { values } = parseArgs({
		args: [...argv],
		strict: true,
		allowPositionals: false,
		options: {
			live: { type: "boolean", default: false },
			calibrate: { type: "boolean", default: false },
			repeats: { type: "string" },
			seed: { type: "string" },
			scenario: { type: "string", multiple: true },
			"scenarios-dir": { type: "string" },
			out: { type: "string" },
			"min-pass-rate": { type: "string" },
			"min-judge-rate": { type: "string" },
			"min-agreement": { type: "string" },
			help: { type: "boolean", default: false },
		},
	});
	const minJudge = values["min-judge-rate"];
	return {
		live: values.live,
		calibrate: values.calibrate,
		help: values.help,
		repeats: number(
			values.repeats,
			"repeats",
			DEFAULT_REPEATS,
			(n) => Number.isInteger(n) && n >= 1 && n <= 100,
		),
		seed: number(
			values.seed,
			"seed",
			DEFAULT_SEED,
			(n) => Number.isInteger(n) && n >= 0,
		),
		names: values.scenario ?? [],
		scenarios_dir: resolve(values["scenarios-dir"] ?? DEFAULT_SCENARIOS_DIR),
		out: resolve(values.out ?? DEFAULT_OUT_DIR),
		min_pass_rate: number(values["min-pass-rate"], "min-pass-rate", 1, isRate),
		min_judge_rate:
			minJudge === undefined
				? undefined
				: number(minJudge, "min-judge-rate", 0, isRate),
		min_agreement: number(
			values["min-agreement"],
			"min-agreement",
			DEFAULT_MIN_AGREEMENT,
			isRate,
		),
	};
}

function select(all: Scenario[], names: readonly string[]): Scenario[] {
	if (names.length === 0) return all;
	const unknown = names.filter((n) => !all.some((s) => s.name === n));
	if (unknown.length > 0)
		throw new UsageError(`unknown scenario(s): ${unknown.join(", ")}`);
	return all.filter((s) => names.includes(s.name));
}

async function calibrate(
	ctx: EvalCallersContext,
	judge: JudgeModel,
	minAgreement: number,
): Promise<number> {
	const rubric = loadRubric(RUBRIC_PATH);
	const report = await measureAgreement(
		judge,
		rubric,
		loadCalibration(CALIBRATION_PATH),
	);
	ctx.stdout(
		`eval:callers calibration, judge: ${report.judge}: ${report.items} labelled calls, tolerance ${report.tolerance}\n`,
	);
	for (const [criterion, entry] of Object.entries(report.per_criterion))
		ctx.stdout(
			`  ${criterion.padEnd(28)} agreement ${entry.agreed}/${entry.total} (${Math.round(entry.rate * 100)}%)\n`,
		);
	for (const d of report.disagreements)
		ctx.stdout(
			`  - ${d.item} ${d.criterion}: label ${d.label}, judge ${d.got ?? "none"}\n`,
		);
	const ok = report.overall_rate >= minAgreement;
	ctx.stdout(
		`overall agreement ${Math.round(report.overall_rate * 100)}% (threshold ${Math.round(minAgreement * 100)}%): ${ok ? "PASS" : "FAIL"}\n`,
	);
	ctx.stdout(`CAVEAT: ${report.caveat}\n`);
	return ok ? 0 : 1;
}

export async function runEvalCallersCli(
	ctx: EvalCallersContext,
): Promise<number> {
	let args: ReturnType<typeof parse>;
	try {
		args = parse(ctx.argv);
	} catch (error) {
		ctx.stderr(
			`eval:callers: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`,
		);
		return 2;
	}
	if (args.help) {
		ctx.stdout(USAGE);
		return 0;
	}
	let live: HarnessOptions["receptionist"] | undefined;
	let caller: HarnessOptions["caller"] = (s, seed) =>
		new ScriptedCaller(s.caller_stand_in, seed);
	let judge: () => JudgeModel = () => new ScriptedJudge();
	let replyJudge: Pick<
		HarnessOptions,
		"reply_judge" | "reply_judge_timeout_ms" | "llm_timeout_ms"
	> = {};
	if (args.live) {
		const providers = resolveLiveEvalProviders(
			ctx.env,
			resolveLiveModel(ctx.env),
		);
		if (!providers.ok) {
			ctx.stdout(
				`eval:callers BLOCKED: --live needs a configured receptionist model, caller model and judge model. Nothing was run. Missing:\n${providers.missing.map((m) => `- ${m}\n`).join("")}`,
			);
			return BLOCKED_EXIT;
		}
		live = () => providers.receptionist;
		caller = () => providers.caller;
		judge = () => providers.judge;
		replyJudge = {
			reply_judge: providers.reply_judge,
			reply_judge_timeout_ms: providers.reply_judge_timeout_ms,
			llm_timeout_ms: providers.receptionist_timeout_ms,
		};
	}
	if (args.calibrate) return calibrate(ctx, judge(), args.min_agreement);
	let scenarios: Scenario[];
	try {
		scenarios = select(loadScenarios(args.scenarios_dir), args.names);
	} catch (error) {
		ctx.stderr(
			`eval:callers: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		return 2;
	}
	const mode = live === undefined ? "stand-in" : "live";
	ctx.stdout(
		`eval:callers: ${scenarios.length} scenario(s) x ${args.repeats} run(s), ${mode} mode${mode === "stand-in" ? " (scripted caller, scripted receptionist model, scripted judge: proves the wiring, not a model)" : " (spends real tokens)"}\n`,
	);
	const report = await runHarness({
		mode,
		scenarios,
		demo: loadDemoBusiness(),
		rubric: loadRubric(RUBRIC_PATH),
		repeats: args.repeats,
		base_seed: args.seed,
		thresholds: {
			min_pass_rate: args.min_pass_rate,
			...(args.min_judge_rate === undefined
				? {}
				: { min_judge_rate: args.min_judge_rate }),
		},
		caller,
		judge,
		...(live === undefined ? {} : { receptionist: live }),
		...replyJudge,
		now: ctx.now ?? (() => new Date()),
		onRun(scenario, run) {
			const broken = [
				...run.failures,
				...run.hard_rules
					.filter((h) => !h.ok)
					.map((h) => `hard rule ${h.rule}: ${h.details.join("; ")}`),
			];
			ctx.stdout(
				`${run.passed ? "PASS" : "FAIL"} ${scenario.name} seed=${run.seed} turns=${run.turns} judge=${run.judge.passed ? "pass" : "fail"}\n`,
			);
			for (const line of broken) ctx.stdout(`     - ${line}\n`);
			for (const note of run.notes ?? []) ctx.stdout(`     NOTE: ${note}\n`);
		},
	});
	const paths = writeReport(report, args.out);
	const o = report.overall;
	ctx.stdout(
		`\nruns: ${o.passed}/${o.runs} passed (${Math.round(o.pass_rate * 100)}%); scenarios with all runs passed: ${Math.round(o.pass_all_rate * 100)}%; judge passed ${Math.round(o.judge_pass_rate * 100)}%\n`,
	);
	ctx.stdout(`report: ${paths[0]}\nsummary: ${paths[1]}\n`);
	ctx.stdout(
		report.verdict.ok
			? "verdict: PASS (thresholds hold)\n"
			: `verdict: FAIL (${report.verdict.reasons.join("; ")})\n`,
	);
	return report.verdict.ok ? 0 : 1;
}

if (isDirectRun(import.meta.url)) {
	process.exitCode = await runEvalCallersCli({
		argv: process.argv.slice(2),
		env: process.env,
		stdout: (text) => {
			process.stdout.write(text);
		},
		stderr: (text) => {
			process.stderr.write(text);
		},
	});
}
