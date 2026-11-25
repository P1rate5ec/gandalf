import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Clock } from "../adapters/clock/port.js";
import { SystemClock } from "../adapters/clock/system.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { describeFailure } from "../db/describe_failure.js";
import { printableClass } from "../db/errors.js";
import {
	runBounded,
	SYSTEM_TIMERS,
	type Timers,
} from "../services/preflight/bounded.js";
import {
	businessLoaded,
	businessNotLoaded,
	decideAppointments,
	decideBusinessFacts,
} from "../services/preflight/checks_business.js";
import { carrierChecks } from "../services/preflight/checks_carrier.js";
import {
	decideClock,
	decideReachable,
	decideRole,
	decideSchema,
	notRun,
} from "../services/preflight/checks_database.js";
import {
	checkBrainEnv,
	checkDatabaseTarget,
	checkModelEnv,
} from "../services/preflight/checks_env.js";
import {
	decideGate,
	parseLastGateRecord,
} from "../services/preflight/checks_gate.js";
import {
	decideBreakers,
	decidePending,
	decideSpoolDirectory,
	decideSpoolLock,
} from "../services/preflight/checks_spool.js";
import {
	failureFacts,
	probeDatabase,
	readClockFacts,
	readRoleFacts,
	readSchemaFacts,
} from "../services/preflight/db_reads.js";
import {
	buildReport,
	type CheckId,
	type CheckResult,
	crashDocument,
	type PreflightMode,
	renderText,
} from "../services/preflight/report.js";
import { RUN_VERDICTS } from "./ci_local.js";
import { liveModelMissing, unknownModelVariables } from "./live_model.js";
import { isDirectRun, MAX_MISSING, migrateSetting } from "./open_database.js";
import { type GitRunner, gitRunner, readGateGit } from "./preflight_git.js";
import {
	COULD_NOT_RUN_EXIT,
	type Options,
	parseOptions,
	USAGE,
	USAGE_EXIT,
} from "./preflight_options.js";
import {
	openPreflightDatabase,
	type PreflightDatabase,
	pendingSpool,
	readGateRuns,
	spoolDirectoryFacts,
	startLockFacts,
} from "./preflight_probes.js";

export {
	COULD_NOT_RUN_EXIT,
	SCRIPT_NAME,
	USAGE,
	USAGE_EXIT,
} from "./preflight_options.js";

import { DEFAULT_SPOOL_DIR } from "./spool_replay.js";

/*
 * `pnpm preflight [--for live] [--json]`: the read-only check an operator runs before a
 * supervised call. One line per check (pass, warn, fail or unknown), then a summary.
 *
 * - Read-only: it writes nothing to the database, the spool directory or any file and takes
 *   no lock, so it is safe beside a brain that is serving calls.
 * - It prints names of variables, paths inside the repository, counts and fixed codes; never
 *   a value of a variable, a connection string, a host, a token or a caller's data.
 * - It fails closed: every check runs under a bound (services/preflight/bounded.ts); one that
 *   cannot run is `fail` or `unknown`, never pass, and never ends the run.
 * - It reads `process.env` as every command does, and no `.env` file.
 *
 * Exit: 0 no line failed or is unknown (warnings allowed; lines skipped by design allowed
 * unless `--for live`); 1 otherwise; 2 usage (also an `--expect-brain` value that is neither
 * `stopped` nor `running`); 3 the command itself could not run (`--json`
 * then prints a small error document).
 */

export const DEFAULT_CHECK_TIMEOUT_MS = 10_000;
export interface PreflightContext {
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly clock: Clock;
	readonly timers: Timers;
	/** The bound of each check, and of closing the database. */
	readonly timeoutMs: number;
	/** Where docs/status/gate_runs.jsonl and the git working tree are. */
	readonly repoRoot: string;
	/** What a relative SPOOL_DIR is resolved against, as the brain resolves it. */
	readonly cwd: string;
	readonly businessConfigPath: string;
	/** Undefined: the embedded database, which is not opened. */
	openDatabase(
		env: Readonly<Record<string, string | undefined>>,
	): Promise<PreflightDatabase | undefined>;
	readonly git: GitRunner;
	stdout(text: string): void;
	stderr(text: string): void;
}

type Bound = (
	ids: readonly CheckId[],
	unrunnable: "fail" | "unknown",
	run: (signal: AbortSignal) => Promise<CheckResult[]> | CheckResult[],
) => Promise<CheckResult[]>;

const DEPENDENT: readonly CheckId[] = [
	"database.schema",
	"database.role",
	"database.clock",
];

/** Check 3 and 6: reachable first; the other three only on a database that answered. */
async function databaseLines(
	mode: PreflightMode,
	ctx: PreflightContext,
	bound: Bound,
): Promise<CheckResult[]> {
	let handle: PreflightDatabase | undefined;
	const reachable = await bound(
		["database.reachable"],
		"fail",
		async (signal) => {
			let opened: PreflightDatabase | undefined;
			try {
				opened = await ctx.openDatabase(ctx.env);
			} catch (error) {
				// A server that refuses at connect is told apart from one that is not there.
				return [decideReachable(failureFacts(error))];
			}
			if (signal.aborted) {
				// The bound passed while it was opening: nobody waits for it any more.
				void opened?.close().catch(() => undefined);
				return [];
			}
			if (opened === undefined)
				return notRun(
					["database.reachable"],
					"embedded_database_not_opened",
					mode,
				);
			handle = opened;
			return [decideReachable(await probeDatabase(opened.db))];
		},
	);
	const opened = handle;
	try {
		if (opened === undefined || reachable[0]?.status !== "pass")
			return [
				...reachable,
				...notRun(
					DEPENDENT,
					reachable[0]?.code === "embedded_database_not_opened"
						? "embedded_database_not_opened"
						: "database_unreachable",
					mode,
				),
			];
		return [
			...reachable,
			...(await bound(["database.schema"], "fail", async () => [
				decideSchema(await readSchemaFacts(opened.db), MAX_MISSING),
			])),
			...(await bound(["database.role"], "unknown", async () => [
				decideRole(opened.driver, await readRoleFacts(opened.db), mode),
			])),
			...(await bound(["database.clock"], "unknown", async () => [
				decideClock(await readClockFacts(opened.db, ctx.clock)),
			])),
		];
	} finally {
		if (opened !== undefined) await closeBounded(opened, ctx);
	}
}

/** Closes the handle, waiting at most the bound; a close that fails or hangs changes nothing. */
function closeBounded(
	handle: PreflightDatabase,
	ctx: PreflightContext,
): Promise<void> {
	return new Promise((done) => {
		const cancel = ctx.timers.set(done, ctx.timeoutMs);
		const finish = () => {
			cancel();
			done();
		};
		Promise.resolve()
			.then(() => handle.close())
			.then(finish, finish);
	});
}

/** Check 4. The path is named only when it is the default: SPOOL_DIR's value is not printed. */
async function spoolLines(
	{ mode, expectBrain }: Options,
	ctx: PreflightContext,
	bound: Bound,
): Promise<CheckResult[]> {
	const configured = ctx.env.SPOOL_DIR || undefined;
	const directory = resolve(ctx.cwd, configured ?? DEFAULT_SPOOL_DIR);
	const label =
		configured === undefined
			? DEFAULT_SPOOL_DIR
			: "the directory SPOOL_DIR names";
	return [
		...(await bound(["spool.directory"], "fail", async () => [
			decideSpoolDirectory(await spoolDirectoryFacts(directory), label),
		])),
		// One read of the lock module's own inspection answers both lines.
		...(await bound(["spool.lock", "spool.breakers"], "unknown", async () => {
			const seen = await startLockFacts(directory);
			return [
				decideSpoolLock(seen, mode, expectBrain),
				decideBreakers(seen.breaker_files, seen.state === "breaker_files"),
			];
		})),
		...(await bound(["spool.pending"], "fail", async () => [
			decidePending(await pendingSpool(directory)),
		])),
	];
}

async function gather(
	options: Options,
	ctx: PreflightContext,
): Promise<CheckResult[]> {
	const { mode } = options;
	const bound: Bound = (ids, unrunnable, run) =>
		runBounded({ ids, timeoutMs: ctx.timeoutMs, unrunnable, run }, ctx.timers);
	return [
		// Checks 1 and 2: as the brain reads its environment (src/cli/brain_server.ts).
		...(await bound(["env.brain"], "fail", () => [checkBrainEnv(ctx.env)])),
		// No client is built: a factory logs the model id it does not know (review DR2-2).
		...(await bound(["env.model"], "fail", () => [
			checkModelEnv({
				missing: liveModelMissing(ctx.env),
				unknown_model_variables: unknownModelVariables(ctx.env),
			}),
		])),
		...(await bound(["env.carrier", "env.delivery"], "fail", () =>
			carrierChecks(ctx.env),
		)),
		...(await bound(["database.target"], "fail", () => [
			checkDatabaseTarget(ctx.env, mode, migrateSetting(ctx.env)),
		])),
		...(await databaseLines(mode, ctx, bound)),
		...(await spoolLines(options, ctx, bound)),
		// Check 5. The loader's message can name a path or quote the file: its class only.
		...(await bound(
			["config.business", "config.facts", "config.appointments"],
			"fail",
			() => {
				let config: ReturnType<typeof loadBusinessConfig>;
				try {
					config = loadBusinessConfig(ctx.businessConfigPath);
				} catch (error) {
					return businessNotLoaded(printableClass(error));
				}
				return [
					businessLoaded(),
					decideBusinessFacts(config, mode),
					decideAppointments(config),
				];
			},
		)),
		// Check 7.
		...(await bound(["gate.last_run"], "unknown", async (signal) => {
			const text = await readGateRuns(ctx.repoRoot);
			const record =
				text === undefined
					? undefined
					: parseLastGateRecord(text, RUN_VERDICTS);
			const git = await readGateGit(
				ctx.git,
				ctx.repoRoot,
				record?.commit,
				signal,
			).catch(() => ({}));
			return [decideGate(record, git)];
		})),
	];
}

/** The clock's reading for the report; undefined when the clock throws (DR2-12). */
function readClock(ctx: PreflightContext): Date | undefined {
	try {
		return ctx.clock.now();
	} catch {
		return undefined;
	}
}

/** Runs the checks and prints them; returns the exit code. Never throws. */
export async function runPreflight(
	argv: string[],
	ctx: PreflightContext,
): Promise<number> {
	let json = false;
	try {
		const options = parseOptions(argv);
		if (options === undefined) {
			ctx.stderr(USAGE);
			return USAGE_EXIT;
		}
		json = options.json;
		const results = await gather(options, ctx);
		// A clock that cannot be read costs the timestamp, never the finished lines.
		const report = buildReport(results, options.mode, readClock(ctx));
		ctx.stdout(
			options.json
				? `${JSON.stringify(report, null, 2)}\n`
				: renderText(report),
		);
		return report.summary.exit_code;
	} catch (error) {
		// The class and a plain code only; with --json a consumer still gets one document.
		try {
			ctx.stderr(`preflight: could not run: ${describeFailure(error)}\n`);
		} catch {
			// nowhere left to say it; the exit code still does
		}
		if (json)
			try {
				ctx.stdout(`${JSON.stringify(crashDocument(printableClass(error)))}\n`);
			} catch {
				// the stream that failed is the one that would carry it
			}
		return COULD_NOT_RUN_EXIT;
	}
}

export function defaultContext(): PreflightContext {
	return {
		env: process.env,
		clock: new SystemClock(),
		timers: SYSTEM_TIMERS,
		timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
		repoRoot: fileURLToPath(new URL("../../", import.meta.url)),
		cwd: process.cwd(),
		businessConfigPath: DEFAULT_BUSINESS_CONFIG_PATH,
		openDatabase: openPreflightDatabase,
		git: gitRunner(),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	};
}

if (isDirectRun(import.meta.url)) {
	// DR2-19: a reader that closed the pipe (`| true`) is reported by the stream as an event,
	// not as a throw. End quietly with the could-not-run code: no message, no stack.
	for (const stream of [process.stdout, process.stderr])
		stream.on("error", () => process.exit(COULD_NOT_RUN_EXIT));
	let code = COULD_NOT_RUN_EXIT;
	try {
		code = await runPreflight(process.argv.slice(2), defaultContext());
	} catch {
		process.stderr.write("preflight: could not run\n");
	}
	// Flush, then end at once: a connection that never answered must not keep the command alive.
	process.exitCode = code;
	await new Promise<void>((done) =>
		process.stdout.write("", () => process.stderr.write("", () => done())),
	);
	process.exit(code);
}
