import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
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
} from "../services/doctor/bounded.js";
import {
	businessLoaded,
	businessNotLoaded,
	decideAppointments,
	decideBusinessFacts,
} from "../services/doctor/checks_business.js";
import {
	decideClock,
	decideReachable,
	decideRole,
	decideSchema,
	notRun,
} from "../services/doctor/checks_database.js";
import {
	checkBrainEnv,
	checkDatabaseTarget,
	checkModelEnv,
} from "../services/doctor/checks_env.js";
import {
	decideGate,
	parseLastGateRecord,
} from "../services/doctor/checks_gate.js";
import {
	decideBreakers,
	decidePending,
	decideSpoolDirectory,
	decideSpoolLock,
} from "../services/doctor/checks_spool.js";
import {
	probeDatabase,
	readClockFacts,
	readMissingSchema,
	readRoleFacts,
} from "../services/doctor/db_reads.js";
import {
	buildReport,
	type CheckId,
	type CheckResult,
	type DoctorMode,
	renderText,
} from "../services/doctor/report.js";
import {
	breakerFileCount,
	type DoctorDatabase,
	gitHead,
	openDoctorDatabase,
	pendingSpool,
	readGateRuns,
	spoolDirectoryFacts,
	spoolLockState,
} from "./doctor_probes.js";
import { resolveLiveModel } from "./live_model.js";
import { isDirectRun } from "./open_database.js";
import { DEFAULT_SPOOL_DIR } from "./spool_replay.js";

/*
 * `pnpm doctor [--for live] [--json]`: the read-only check an operator runs before a
 * supervised call. One line per check (pass, warn, fail or unknown), then a summary.
 *
 * - Read-only: it writes nothing to the database, the spool directory or any file and takes
 *   no lock, so it is safe beside a brain that is serving calls.
 * - It prints names of variables, paths inside the repository, counts and fixed codes; never
 *   a value of a variable, a connection string, a host, a token or a caller's data.
 * - It fails closed: every check runs under a bound (services/doctor/bounded.ts); one that
 *   cannot run is `fail` or `unknown`, never pass, and never ends the run.
 * - It reads `process.env` as every command does, and no `.env` file.
 *
 * Exit: 0 no line failed (warnings allowed); 1 a line failed, or with `--for live` a line is
 * unknown; 2 usage; 3 the command itself could not run.
 */

export const DEFAULT_CHECK_TIMEOUT_MS = 10_000;
export const USAGE_EXIT = 2;
export const COULD_NOT_RUN_EXIT = 3;
const USAGE = "usage: pnpm doctor [--for live] [--json]\n";

export interface DoctorContext {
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
	): Promise<DoctorDatabase | undefined>;
	gitHead(repoRoot: string, signal: AbortSignal): Promise<string | undefined>;
	stdout(text: string): void;
	stderr(text: string): void;
}

function parseOptions(
	argv: string[],
): { mode: DoctorMode; json: boolean } | undefined {
	try {
		const { values } = parseArgs({
			args: argv,
			options: { for: { type: "string" }, json: { type: "boolean" } },
			strict: true,
			allowPositionals: false,
		});
		if (values.for !== undefined && values.for !== "live") return undefined;
		return {
			mode: values.for === "live" ? "live" : "default",
			json: values.json === true,
		};
	} catch {
		return undefined;
	}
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
	ctx: DoctorContext,
	bound: Bound,
): Promise<CheckResult[]> {
	let handle: DoctorDatabase | undefined;
	const reachable = await bound(
		["database.reachable"],
		"fail",
		async (signal) => {
			const opened = await ctx.openDatabase(ctx.env);
			if (signal.aborted) {
				// The bound passed while it was opening: nobody waits for it any more.
				void opened?.close().catch(() => undefined);
				return [];
			}
			if (opened === undefined)
				return notRun(["database.reachable"], "embedded_database_not_opened");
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
				),
			];
		return [
			...reachable,
			...(await bound(["database.schema"], "fail", async () => [
				decideSchema(await readMissingSchema(opened.db)),
			])),
			...(await bound(["database.role"], "unknown", async () => [
				decideRole(opened.driver, await readRoleFacts(opened.db)),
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
	handle: DoctorDatabase,
	ctx: DoctorContext,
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
	ctx: DoctorContext,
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
		...(await bound(["spool.lock"], "unknown", async () => [
			decideSpoolLock(await spoolLockState(directory)),
		])),
		...(await bound(["spool.breakers"], "unknown", async () => [
			decideBreakers(await breakerFileCount(directory)),
		])),
		...(await bound(["spool.pending"], "fail", async () => [
			decidePending(await pendingSpool(directory)),
		])),
	];
}

async function gather(
	mode: DoctorMode,
	ctx: DoctorContext,
): Promise<CheckResult[]> {
	const bound: Bound = (ids, unrunnable, run) =>
		runBounded({ ids, timeoutMs: ctx.timeoutMs, unrunnable, run }, ctx.timers);
	return [
		// Checks 1 and 2: as the brain reads its environment (src/cli/brain_server.ts).
		...(await bound(["env.brain"], "fail", () => [checkBrainEnv(ctx.env)])),
		...(await bound(["env.model"], "fail", () => {
			const live = resolveLiveModel(ctx.env);
			return [
				checkModelEnv(
					live.ok ? { ok: true } : { ok: false, missing: live.missing },
				),
			];
		})),
		...(await bound(["database.target"], "fail", () => [
			checkDatabaseTarget(ctx.env, mode),
		])),
		...(await databaseLines(ctx, bound)),
		...(await spoolLines(ctx, bound)),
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
			const record = text === undefined ? undefined : parseLastGateRecord(text);
			const head = await ctx
				.gitHead(ctx.repoRoot, signal)
				.catch(() => undefined);
			return [decideGate(record, head)];
		})),
	];
}

/** Runs the checks and prints them; returns the exit code. Never throws. */
export async function runDoctor(
	argv: string[],
	ctx: DoctorContext,
): Promise<number> {
	try {
		const options = parseOptions(argv);
		if (options === undefined) {
			ctx.stderr(USAGE);
			return USAGE_EXIT;
		}
		const results = await gather(options.mode, ctx);
		const report = buildReport(results, options.mode, ctx.clock.now());
		ctx.stdout(
			options.json
				? `${JSON.stringify(report, null, 2)}\n`
				: renderText(report),
		);
		return report.summary.exit_code;
	} catch (error) {
		try {
			ctx.stderr(`doctor: could not run: ${describeFailure(error)}\n`);
		} catch {
			// nowhere left to say it; the exit code still does
		}
		return COULD_NOT_RUN_EXIT;
	}
}

export function defaultContext(): DoctorContext {
	return {
		env: process.env,
		clock: new SystemClock(),
		timers: SYSTEM_TIMERS,
		timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
		repoRoot: fileURLToPath(new URL("../../", import.meta.url)),
		cwd: process.cwd(),
		businessConfigPath: DEFAULT_BUSINESS_CONFIG_PATH,
		openDatabase: openDoctorDatabase,
		gitHead,
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	};
}

if (isDirectRun(import.meta.url)) {
	let code = COULD_NOT_RUN_EXIT;
	try {
		code = await runDoctor(process.argv.slice(2), defaultContext());
	} catch {
		process.stderr.write("doctor: could not run\n");
	}
	// Flush, then end at once: a connection that never answered must not keep the command alive.
	process.exitCode = code;
	await new Promise<void>((done) =>
		process.stdout.write("", () => process.stderr.write("", () => done())),
	);
	process.exit(code);
}
