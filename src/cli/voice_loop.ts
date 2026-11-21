/**
 * `pnpm voice:loop`: the text-level robot caller and latency harness (docs/runbooks/voice_loop.md).
 * It plays caller scripts against a running brain over its HTTP API, exactly as a voice
 * transport would with text where the audio would be, and reports per-turn latency, barge-ins,
 * digit errors caught at read-back and contract errors, with a verdict against pass bars.
 *
 * Usage: tsx src/cli/voice_loop.ts --base-url URL [--script NAME]... [--seed S]
 *          [--brain-model scripted|live] [--report-via spoken|input]
 *          [--max-first-say-p95-ms N] [--max-first-say-p50-ms N] [--max-barge-in-p95-ms N]
 *          [--timeout-ms N] [--out FILE]
 *        tsx src/cli/voice_loop.ts --list
 *
 * The bearer token is read from the environment variable BRAIN_API_TOKEN, here and nowhere
 * else in the harness, and is never printed. --base-url is an https origin, or plain http to
 * this machine only (the token travels with every request). --brain-model declares what model
 * the brain under test runs: the command cannot see it, and a report says so when it is not
 * declared. What a run proves and does not prove: docs/runbooks/voice_loop.md.
 *
 * Exit: 0 every bar holds; 1 a bar failed, had no data, or a call failed; 2 usage;
 * 3 BLOCKED (no URL, no token, or the brain did not answer, refused the token or is not ready:
 * nothing was measured).
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { BrainClient } from "../voice_loop/brain_client.js";
import {
	BrainRefusedError,
	BrainTransportError,
} from "../voice_loop/errors.js";
import { LatencyRecorder } from "../voice_loop/latency_recorder.js";
import {
	buildReport,
	DEFAULT_BARS,
	type ModelKind,
	type PassBars,
	renderTable,
	type VoiceLoopReport,
} from "../voice_loop/latency_report.js";
import { type CallResult, playScript } from "../voice_loop/robot_caller.js";
import type { CallerScript } from "../voice_loop/script.js";
import { HARNESS_SCRIPTS, scriptNamed } from "../voice_loop/scripts/index.js";
import { isDirectRun } from "./open_database.js";

/** The variable the bearer token is read from: the same secret `pnpm brain` is started with. */
export const TOKEN_VARIABLE = "BRAIN_API_TOKEN";
/** The BLOCKED convention of `pnpm test:pg` and `pnpm eval:callers`. */
const BLOCKED_EXIT = 3;
const DEFAULT_TIMEOUT_MS = 30_000;
const PROVIDER = "voice-loop";

const USAGE =
	"usage: tsx src/cli/voice_loop.ts --base-url URL [--script NAME]... [--seed S] [--brain-model scripted|live] [--report-via spoken|input] [--max-first-say-p95-ms N] [--max-first-say-p50-ms N] [--max-barge-in-p95-ms N] [--timeout-ms N] [--out FILE] | --list\n";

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
		scripts: {
			name: string;
			outcome: CallResult["outcome"];
			call_id: string | null;
			end_reason: string | null;
			steps_played: number;
			failure?: CallResult["failure"];
		}[];
	};
};

class UsageError extends Error {}

/** A plain decimal: digits, optionally a point and more digits. No sign, exponent or spaces. */
const PLAIN_DECIMAL = /^\d+(\.\d+)?$/;

function number(
	value: string | undefined,
	name: string,
	check: (n: number) => boolean,
): number | undefined {
	if (value === undefined) return undefined;
	const n = Number(value);
	if (!PLAIN_DECIMAL.test(value) || !Number.isFinite(n) || !check(n))
		throw new UsageError(`--${name} has an invalid value`);
	return n;
}

function oneOf<T extends string>(
	value: string | undefined,
	name: string,
	allowed: readonly T[],
): T | undefined {
	if (value === undefined) return undefined;
	if (!(allowed as readonly string[]).includes(value))
		throw new UsageError(`--${name} must be one of: ${allowed.join(", ")}`);
	return value as T;
}

/** The only hosts plain http may go to: the token would otherwise travel unencrypted. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
	"127.0.0.1",
	"[::1]",
	"localhost",
]);

/** An https origin, or http to this machine, with nothing else. The value is never echoed. */
function baseUrl(value: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new UsageError("--base-url has an invalid value");
	}
	if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname))
		throw new UsageError(
			"--base-url has an invalid value (plain http only to 127.0.0.1, [::1] or localhost; any other host must be https)",
		);
	if (
		(url.protocol !== "https:" && url.protocol !== "http:") ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== "" ||
		(url.pathname !== "/" && url.pathname !== "")
	)
		throw new UsageError(
			"--base-url has an invalid value (an https origin, or http to this machine only: no credentials, path or query)",
		);
	return url.origin;
}

function parse(argv: readonly string[]) {
	let values: Record<string, string | boolean | string[] | undefined>;
	try {
		({ values } = parseArgs({
			args: [...argv],
			strict: true,
			allowPositionals: false,
			options: {
				"base-url": { type: "string" },
				script: { type: "string", multiple: true },
				seed: { type: "string" },
				"brain-model": { type: "string" },
				"report-via": { type: "string" },
				"max-first-say-p95-ms": { type: "string" },
				"max-first-say-p50-ms": { type: "string" },
				"max-barge-in-p95-ms": { type: "string" },
				"timeout-ms": { type: "string" },
				out: { type: "string" },
				list: { type: "boolean", default: false },
				help: { type: "boolean", default: false },
			},
		}));
	} catch {
		// parseArgs names the argument in its message; an argument may hold a URL with a credential.
		throw new UsageError("an argument is not recognised or has no value");
	}
	const text = (name: string): string | undefined =>
		values[name] as string | undefined;
	const names = (values.script as string[] | undefined) ?? [];
	let scripts: CallerScript[];
	try {
		scripts =
			names.length === 0 ? [...HARNESS_SCRIPTS] : names.map(scriptNamed);
	} catch (error) {
		throw new UsageError(
			error instanceof Error ? error.message : "unknown script",
		);
	}
	const p50 = number(
		text("max-first-say-p50-ms"),
		"max-first-say-p50-ms",
		(n) => n >= 0,
	);
	const bars: PassBars = {
		first_say_p95_ms:
			number(
				text("max-first-say-p95-ms"),
				"max-first-say-p95-ms",
				(n) => n >= 0,
			) ?? DEFAULT_BARS.first_say_p95_ms,
		barge_in_p95_ms:
			number(
				text("max-barge-in-p95-ms"),
				"max-barge-in-p95-ms",
				(n) => n >= 0,
			) ?? DEFAULT_BARS.barge_in_p95_ms,
		...(p50 === undefined ? {} : { first_say_p50_ms: p50 }),
	};
	const model_kind: ModelKind =
		oneOf(text("brain-model"), "brain-model", ["scripted", "live"] as const) ??
		"undeclared";
	const url = text("base-url");
	return {
		help: values.help === true,
		list: values.list === true,
		base_url: url === undefined ? undefined : baseUrl(url),
		scripts,
		seed:
			number(
				text("seed"),
				"seed",
				(n) => Number.isInteger(n) && n <= 0xffffffff,
			) ?? 1,
		model_kind,
		report_via:
			oneOf(text("report-via"), "report-via", ["spoken", "input"] as const) ??
			"spoken",
		bars,
		timeout_ms:
			number(
				text("timeout-ms"),
				"timeout-ms",
				(n) => Number.isInteger(n) && n > 0,
			) ?? DEFAULT_TIMEOUT_MS,
		out: text("out"),
	};
}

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

function scriptLine(result: CallResult): string {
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
	let args: ReturnType<typeof parse>;
	try {
		args = parse(ctx.argv);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		ctx.stderr(`voice:loop: ${error.message}\n${USAGE}`);
		return 2;
	}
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
		request_timeout_ms: args.timeout_ms,
	});
	const blocked = await notReady(client);
	if (blocked !== undefined) {
		ctx.stderr(`voice:loop BLOCKED: ${blocked}; nothing was run\n`);
		return BLOCKED_EXIT;
	}

	const run_id = ctx.run_id ?? randomUUID();
	const recorder = new LatencyRecorder();
	const now = ctx.monotonic_ms ?? (() => performance.now());
	ctx.stdout(
		`voice:loop: ${args.scripts.length} script(s) against ${args.base_url}, seed ${args.seed}, reports by ${args.report_via === "spoken" ? "/spoken" : "the next input"}\n`,
	);
	const results: CallResult[] = [];
	for (const script of args.scripts) {
		const result = await playScript(
			{ transport: client, recorder, now },
			script,
			{
				seed: args.seed,
				provider: PROVIDER,
				provider_call_id: `${script.name}:${run_id}`,
				report_via: args.report_via,
			},
		);
		results.push(result);
		ctx.stdout(scriptLine(result));
	}
	const report = buildReport(recorder.snapshot(), {
		model_kind: args.model_kind,
		generated_at: (ctx.now ?? (() => new Date()))(),
		bars: args.bars,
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
				scripts: results.map((r) => ({
					name: r.script,
					outcome: r.outcome,
					call_id: r.call_id,
					end_reason: r.summary?.end_reason ?? null,
					steps_played: r.steps_played,
					...(r.failure === undefined ? {} : { failure: r.failure }),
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
