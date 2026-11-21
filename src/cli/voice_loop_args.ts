/**
 * The arguments of `pnpm voice:loop` (src/cli/voice_loop.ts): parsing and validation only. It
 * imports nothing from the harness (the import-boundary rule allows that to voice_loop.ts
 * alone), so script names come back as given and the command resolves them.
 */
import { parseArgs } from "node:util";

export const USAGE =
	"usage: tsx src/cli/voice_loop.ts --base-url URL --brain-model scripted|live [--script NAME]... [--repeat N] [--seed S] [--report-via spoken|input] [--letter-z zee|zed] [--max-first-say-p95-ms N] [--max-first-say-p50-ms N] [--max-barge-in-report-idle-p95-ms N] [--max-barge-in-mid-stream-wait-p95-ms N] [--judge-mid-stream-wait] [--min-samples N] [--withheld-limit N] [--calls-per-day-limit N] [--calls-per-number-limit N] [--allow-over-limit] [--caller-id-base E164] [--timeout-ms N] [--out FILE] | --list\n";

export class UsageError extends Error {}

export interface VoiceLoopArgs {
	help: boolean;
	list: boolean;
	base_url: string | undefined;
	/** As given; empty means every harness script. */
	scripts: string[];
	repeat: number;
	seed: number;
	model_kind: "scripted" | "live" | "undeclared";
	report_via: "spoken" | "input";
	letter_z: "zee" | "zed" | undefined;
	max_first_say_p95_ms: number | undefined;
	max_first_say_p50_ms: number | undefined;
	max_barge_in_report_idle_p95_ms: number | undefined;
	max_barge_in_mid_stream_wait_p95_ms: number | undefined;
	/** Judge the mid-stream wait bar (it is reported either way). */
	judge_mid_stream_wait: boolean;
	/** What the brain under test allows in calls with no caller id per rolling 24 hours. */
	withheld_limit: number;
	/** What it allows in calls with a caller id, all numbers together, per rolling 24 hours. */
	calls_per_day_limit: number;
	/** What it allows from one number per rolling 24 hours. */
	calls_per_number_limit: number;
	/** Start although the plan is over one of the three limits. */
	allow_over_limit: boolean;
	/**
	 * E.164 in form; the calls with a number count up from it through the fictional pool, which
	 * the command checks it belongs to. Undefined: the pool from its start.
	 */
	caller_id_base: string | undefined;
	min_samples: number | undefined;
	timeout_ms: number | undefined;
	out: string | undefined;
}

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

/**
 * The brain's default `limits.max_withheld_calls_per_day` (src/config/business.ts). The command
 * cannot read the brain's configuration: `--withheld-limit` must be set to what the brain under
 * test really allows.
 */
export const DEFAULT_WITHHELD_LIMIT = 50;
/** The brain's default `limits.max_calls_per_day`; `--calls-per-day-limit` must match the brain's. */
export const DEFAULT_CALLS_PER_DAY_LIMIT = 500;
/** The brain's default `limits.max_calls_per_number_per_day`; the same goes for it. */
export const DEFAULT_CALLS_PER_NUMBER_LIMIT = 20;

/** E.164 in form: "+", no leading zero, 8 to 15 digits. The value is never echoed. */
function callerIdBase(value: string | undefined): string | undefined {
	if (value !== undefined && !/^\+[1-9]\d{7,14}$/.test(value))
		throw new UsageError("--caller-id-base has an invalid value");
	return value;
}

const FLAGS = [
	"base-url",
	"seed",
	"repeat",
	"brain-model",
	"report-via",
	"letter-z",
	"max-first-say-p95-ms",
	"max-first-say-p50-ms",
	"max-barge-in-report-idle-p95-ms",
	"max-barge-in-mid-stream-wait-p95-ms",
	"withheld-limit",
	"calls-per-day-limit",
	"calls-per-number-limit",
	"caller-id-base",
	"min-samples",
	"timeout-ms",
	"out",
] as const;

/** Throws a UsageError whose message names a flag and never a value. */
export function parseVoiceLoopArgs(argv: readonly string[]): VoiceLoopArgs {
	let values: Record<string, string | boolean | string[] | undefined>;
	try {
		({ values } = parseArgs({
			args: [...argv],
			strict: true,
			allowPositionals: false,
			options: {
				...Object.fromEntries(
					FLAGS.map((flag) => [flag, { type: "string" as const }]),
				),
				script: { type: "string", multiple: true },
				list: { type: "boolean", default: false },
				"judge-mid-stream-wait": { type: "boolean", default: false },
				"allow-over-limit": { type: "boolean", default: false },
				help: { type: "boolean", default: false },
			},
		}));
	} catch {
		// parseArgs names the argument in its message; an argument may hold a URL with a credential.
		throw new UsageError("an argument is not recognised or has no value");
	}
	const text = (name: (typeof FLAGS)[number]): string | undefined =>
		values[name] as string | undefined;
	const limit = (name: (typeof FLAGS)[number]): number | undefined =>
		number(text(name), name, (n) => n >= 0);
	const whole = (name: (typeof FLAGS)[number]): number | undefined =>
		number(text(name), name, (n) => Number.isInteger(n) && n > 0);
	const url = text("base-url");
	return {
		help: values.help === true,
		list: values.list === true,
		base_url: url === undefined ? undefined : baseUrl(url),
		scripts: (values.script as string[] | undefined) ?? [],
		repeat: whole("repeat") ?? 1,
		seed:
			number(
				text("seed"),
				"seed",
				(n) => Number.isInteger(n) && n <= 0xffffffff,
			) ?? 1,
		model_kind:
			oneOf(text("brain-model"), "brain-model", [
				"scripted",
				"live",
			] as const) ?? "undeclared",
		report_via:
			oneOf(text("report-via"), "report-via", ["spoken", "input"] as const) ??
			"spoken",
		letter_z: oneOf(text("letter-z"), "letter-z", ["zee", "zed"] as const),
		max_first_say_p95_ms: limit("max-first-say-p95-ms"),
		max_first_say_p50_ms: limit("max-first-say-p50-ms"),
		max_barge_in_report_idle_p95_ms: limit("max-barge-in-report-idle-p95-ms"),
		max_barge_in_mid_stream_wait_p95_ms: limit(
			"max-barge-in-mid-stream-wait-p95-ms",
		),
		judge_mid_stream_wait: values["judge-mid-stream-wait"] === true,
		withheld_limit: whole("withheld-limit") ?? DEFAULT_WITHHELD_LIMIT,
		calls_per_day_limit:
			whole("calls-per-day-limit") ?? DEFAULT_CALLS_PER_DAY_LIMIT,
		calls_per_number_limit:
			whole("calls-per-number-limit") ?? DEFAULT_CALLS_PER_NUMBER_LIMIT,
		allow_over_limit: values["allow-over-limit"] === true,
		caller_id_base: callerIdBase(text("caller-id-base")),
		min_samples: whole("min-samples"),
		timeout_ms: whole("timeout-ms"),
		out: text("out"),
	};
}
