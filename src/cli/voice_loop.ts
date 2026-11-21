/**
 * `pnpm voice:loop`: the text-level robot caller and latency harness (docs/runbooks/voice_loop.md).
 * It plays caller scripts against a running brain over its HTTP API, exactly as a voice
 * transport would with text where the audio would be, and reports per-turn latency, barge-ins,
 * digit errors caught at read-back and contract errors, with a verdict against pass bars.
 *
 * Usage: tsx src/cli/voice_loop.ts --base-url URL --brain-model scripted|live
 *          [--script NAME]... [--repeat N] [--seed S] [--report-via spoken|input]
 *          [--letter-z zee|zed] [--max-first-say-p95-ms N] [--max-first-say-p50-ms N]
 *          [--max-barge-in-report-idle-p95-ms N] [--max-barge-in-mid-stream-wait-p95-ms N]
 *          [--judge-mid-stream-wait] [--min-samples N] [--withheld-limit N]
 *          [--calls-per-day-limit N] [--calls-per-number-limit N] [--allow-over-limit]
 *          [--caller-id-base E164] [--timeout-ms N] [--out FILE]
 *        tsx src/cli/voice_loop.ts --list
 *
 * The bearer token is read from the environment variable BRAIN_API_TOKEN, here and nowhere
 * else in the harness, and is never printed. --base-url is an https origin, or plain http to
 * this machine only (the token travels with every request). --brain-model declares what model
 * the brain under test runs: the command cannot see it, and a run that does not declare it
 * does not pass. A latency bar is judged on at least --min-samples samples (default 20; fewer
 * is no_data, which does not pass): --repeat plays the scripts that many times to collect
 * them. With a scripted model the latency bars are reported and not judged. What a run proves
 * and does not prove: docs/runbooks/voice_loop.md.
 *
 * Every call is a real call to the brain and counts against its daily call limits. One script
 * per pass withholds its number; every other call carries a fictional caller id of its own
 * (src/voice_loop/run_plan.ts). The plan is printed before the first call, and a plan over
 * --withheld-limit (default 50), --calls-per-day-limit (default 500) or
 * --calls-per-number-limit (default 20) is refused unless --allow-over-limit is given: each must
 * match the brain's configuration (max_withheld_calls_per_day, max_calls_per_day,
 * max_calls_per_number_per_day). A pass means every script reached its point: a call ended
 * before its script's last step fails the run (scripts_cut_short), and so do totals short of
 * what the plan asks for.
 *
 * Exit: 0 every check holds; 1 a check failed or had no data, a call failed or was cut short, a
 * call was answered on the brain's call-limit path, or the model was not declared; 2 usage, a
 * plan over a limit included; 3 BLOCKED (no URL, no token, or the brain did not answer, refused the
 * token or is not ready: nothing was measured).
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { BrainClient } from "../voice_loop/brain_client.js";
import {
	BrainRefusedError,
	BrainTransportError,
} from "../voice_loop/errors.js";
import { LatencyRecorder } from "../voice_loop/latency_recorder.js";
import {
	buildReport,
	DEFAULT_BARS,
	type PassBars,
	renderTable,
	type VoiceLoopReport,
} from "../voice_loop/latency_report.js";
import { checkPlan, PlanRefused } from "../voice_loop/plan_check.js";
import { type CallResult, playScript } from "../voice_loop/robot_caller.js";
import type {
	BrainLimits,
	PlanTotals,
	RunPlan,
} from "../voice_loop/run_plan.js";
import type { CallerScript } from "../voice_loop/script.js";
import { HARNESS_SCRIPTS, scriptNamed } from "../voice_loop/scripts/index.js";
import { DEFAULT_LETTER_Z } from "../voice_loop/speech_channel.js";
import { isDirectRun } from "./open_database.js";
import {
	parseVoiceLoopArgs,
	USAGE,
	UsageError,
	type VoiceLoopArgs,
} from "./voice_loop_args.js";

/** The variable the bearer token is read from: the same secret `pnpm brain` is started with. */
export const TOKEN_VARIABLE = "BRAIN_API_TOKEN";
/** The BLOCKED convention of `pnpm test:pg` and `pnpm eval:callers`. */
const BLOCKED_EXIT = 3;
const DEFAULT_TIMEOUT_MS = 30_000;
const PROVIDER = "voice-loop";

export interface VoiceLoopContext {
	argv: readonly string[];
	/** The process environment: only BRAIN_API_TOKEN is read from it. */
	env: Readonly<Record<string, string | undefined>>;
	stdout(text: string): void;
	stderr(text: string): void;
	now?: () => Date;
	/** The clock every latency figure is taken from (default: performance.now). */
	monotonic_ms?: () => number;
	/** Makes each provider call id unique to this run (default: a random UUID). */
	run_id?: string;
}

/** The JSON file `--out` writes: the report, and how the run was made. No transcript. */
export type VoiceLoopRunFile = VoiceLoopReport & {
	run: {
		run_id: string;
		base_url: string;
		seed: number;
		report_via: "spoken" | "input";
		letter_z: "zee" | "zed";
		repeat: number;
		/** The calls the run set out to make, and the brain's limits it was checked against. */
		plan: RunPlan;
		limits: BrainLimits;
		scripts: {
			name: string;
			/** Which pass over the scripts this call belongs to, from 1. */
			round: number;
			/** The speech-channel seed of this call: the run's seed plus the pass, less one. */
			seed: number;
			/** Whether the call carried a caller id (the number itself is not written). */
			caller_id: "withheld" | "numbered";
			outcome: CallResult["outcome"];
			call_id: string | null;
			end_reason: string | null;
			steps_played: number;
			/** The steps of the script: all of them must be played for it to reach its point. */
			steps_required: number;
			failure?: CallResult["failure"];
			cut_short?: CallResult["cut_short"];
		}[];
	};
};

/** Why the brain cannot be measured right now, or undefined when it is ready. */
async function notReady(client: BrainClient): Promise<string | undefined> {
	try {
		await client.healthz();
	} catch (error) {
		return `the brain did not answer its health check (${error instanceof BrainTransportError ? error.kind : error instanceof Error ? error.name : "error"})`;
	}
	try {
		const ready = await client.readyz();
		if (ready.status === "ready") return undefined;
		return `the brain is not ready (database ${ready.database}, model ${ready.llm_configured ? "configured" : "not configured"})`;
	} catch (error) {
		if (error instanceof BrainRefusedError && error.kind === "unauthorized")
			return `the brain refused the token in ${TOKEN_VARIABLE}`;
		if (error instanceof BrainRefusedError && error.kind === "rate_limited")
			return `the brain is rate limiting this address after bad tokens${error.retry_after_s === undefined ? "" : ` (retry after ${error.retry_after_s} s)`}`;
		return `the brain's readiness check failed (${error instanceof Error ? error.name : "error"})`;
	}
}

const limitsOf = (args: VoiceLoopArgs): BrainLimits => ({
	withheld: args.withheld_limit,
	calls_per_day: args.calls_per_day_limit,
	calls_per_number: args.calls_per_number_limit,
});

function scriptLine(result: CallResult): string {
	if (result.outcome === "call_limited")
		return `voice:loop: ${result.script}: NOT PLAYED: the brain answered on its call-limit path (brain_call_limit_reached)\n`;
	if (result.cut_short !== undefined) {
		const { steps_played, steps, end_reason } = result.cut_short;
		return `voice:loop: ${result.script}: CUT SHORT after ${steps_played} of ${steps} step(s): the call ended (${end_reason}; the brain's end reason: ${result.summary?.end_reason ?? "unknown"}) before the script reached its point (scripts_cut_short)\n`;
	}
	if (result.failure === undefined)
		return `voice:loop: ${result.script}: completed (end: ${result.summary?.end_reason ?? "unknown"}, ${result.steps_played} step(s) played)\n`;
	const { step, error, message } = result.failure;
	const where =
		step !== null
			? `at step ${step + 1}`
			: result.steps_played === 0
				? "before the first step"
				: "at the end of the call";
	return `voice:loop: ${result.script}: FAILED ${where}: ${error}: ${message}\n`;
}

export async function runVoiceLoopCli(ctx: VoiceLoopContext): Promise<number> {
	let args: VoiceLoopArgs;
	let scripts: CallerScript[];
	let plan: RunPlan | undefined;
	let totals: PlanTotals | undefined;
	let planLine = "";
	let callerIds: (string | null)[] = [];
	try {
		args = parseVoiceLoopArgs(ctx.argv);
		try {
			scripts =
				args.scripts.length === 0
					? [...HARNESS_SCRIPTS]
					: args.scripts.map(scriptNamed);
		} catch {
			// The name given is not echoed; the known names are.
			throw new UsageError(
				`--script must be one of: ${HARNESS_SCRIPTS.map((s) => s.name).join(", ")}`,
			);
		}
		if (!args.help && !args.list) {
			try {
				({
					plan,
					ids: callerIds,
					totals,
					lines: planLine,
				} = checkPlan(scripts, {
					repeat: args.repeat,
					limits: limitsOf(args),
					allow_over_limit: args.allow_over_limit,
					...(args.caller_id_base === undefined
						? {}
						: { caller_id_base: args.caller_id_base }),
				}));
			} catch (error) {
				if (error instanceof PlanRefused) throw new UsageError(error.message);
				throw error;
			}
		}
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		ctx.stderr(`voice:loop: ${error.message}\n${USAGE}`);
		return 2;
	}
	const bars: PassBars = {
		first_say_p95_ms:
			args.max_first_say_p95_ms ?? DEFAULT_BARS.first_say_p95_ms,
		barge_in_report_idle_p95_ms:
			args.max_barge_in_report_idle_p95_ms ??
			DEFAULT_BARS.barge_in_report_idle_p95_ms,
		barge_in_mid_stream_wait_p95_ms:
			args.max_barge_in_mid_stream_wait_p95_ms ??
			DEFAULT_BARS.barge_in_mid_stream_wait_p95_ms,
		...(args.max_first_say_p50_ms === undefined
			? {}
			: { first_say_p50_ms: args.max_first_say_p50_ms }),
	};
	const letter_z = args.letter_z ?? DEFAULT_LETTER_Z;
	if (args.help) {
		ctx.stdout(USAGE);
		return 0;
	}
	if (args.list) {
		for (const script of HARNESS_SCRIPTS)
			ctx.stdout(`${script.name} - ${script.description}\n`);
		return 0;
	}
	const token = ctx.env[TOKEN_VARIABLE];
	const missing = [
		...(args.base_url === undefined ? ["--base-url (the brain's origin)"] : []),
		...(token === undefined || token.trim() === ""
			? [
					`the environment variable ${TOKEN_VARIABLE} (the brain's bearer token)`,
				]
			: []),
	];
	if (
		args.base_url === undefined ||
		token === undefined ||
		plan === undefined ||
		totals === undefined ||
		missing.length > 0
	) {
		ctx.stderr(
			`voice:loop BLOCKED: nothing was run. Missing: ${missing.join("; ")}\n`,
		);
		return BLOCKED_EXIT;
	}
	const client = new BrainClient({
		base_url: args.base_url,
		token,
		request_timeout_ms: args.timeout_ms ?? DEFAULT_TIMEOUT_MS,
	});
	const blocked = await notReady(client);
	if (blocked !== undefined) {
		ctx.stderr(`voice:loop BLOCKED: ${blocked}; nothing was run\n`);
		return BLOCKED_EXIT;
	}

	const run_id = ctx.run_id ?? randomUUID();
	const recorder = new LatencyRecorder();
	const now = ctx.monotonic_ms ?? (() => performance.now());
	ctx.stdout(planLine);
	ctx.stdout(
		`voice:loop: ${scripts.length} script(s)${args.repeat === 1 ? "" : ` x ${args.repeat}`} against ${args.base_url}, seed ${args.seed}, reports by ${args.report_via === "spoken" ? "/spoken" : "the next input"}\n`,
	);
	const results: {
		round: number;
		withheld: boolean;
		steps: number;
		result: CallResult;
	}[] = [];
	for (let round = 1; round <= args.repeat; round++)
		for (const script of scripts) {
			// In play order, as callerIdsFor laid them out: null is a withheld number.
			const from_e164 = callerIds[results.length] ?? null;
			const result = await playScript(
				{ transport: client, recorder, now },
				script,
				{
					// A different seed each round, so a repeated script is not distorted the same way.
					seed: (args.seed + round - 1) >>> 0,
					provider: PROVIDER,
					provider_call_id: `${script.name}:${run_id}:${round}`,
					from_e164,
					report_via: args.report_via,
					letter_z,
				},
			);
			results.push({
				round,
				withheld: from_e164 === null,
				steps: script.steps.length,
				result,
			});
			ctx.stdout(scriptLine(result));
		}
	const report = buildReport(recorder.snapshot(), {
		model_kind: args.model_kind,
		generated_at: (ctx.now ?? (() => new Date()))(),
		bars,
		...(args.min_samples === undefined
			? {}
			: { min_samples: args.min_samples }),
		judge: {
			// A report carried inside the next input makes no round trip to measure.
			idle_report: args.report_via === "spoken",
			mid_stream_wait: args.judge_mid_stream_wait,
		},
		plan: totals,
	});
	ctx.stdout(renderTable(report));
	if (args.out !== undefined) {
		const file: VoiceLoopRunFile = {
			...report,
			run: {
				run_id,
				base_url: args.base_url,
				seed: args.seed,
				report_via: args.report_via,
				letter_z,
				repeat: args.repeat,
				plan,
				limits: limitsOf(args),
				scripts: results.map(({ round, withheld, steps, result: r }) => ({
					name: r.script,
					round,
					seed: r.seed,
					caller_id: withheld ? "withheld" : "numbered",
					outcome: r.outcome,
					call_id: r.call_id,
					end_reason: r.summary?.end_reason ?? null,
					steps_played: r.steps_played,
					steps_required: steps,
					...(r.failure === undefined ? {} : { failure: r.failure }),
					...(r.cut_short === undefined ? {} : { cut_short: r.cut_short }),
				})),
			},
		};
		await mkdir(dirname(args.out), { recursive: true });
		await writeFile(args.out, `${JSON.stringify(file, null, 2)}\n`);
		ctx.stdout(`voice:loop: report written to ${args.out}\n`);
	}
	return report.verdict.pass ? 0 : 1;
}

if (isDirectRun(import.meta.url)) {
	process.exitCode = await runVoiceLoopCli({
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
