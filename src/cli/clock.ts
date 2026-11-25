import { createLogger } from "../adapters/logging/logger.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { loadEnv } from "../config/env.js";
import {
	FOLLOW_UP_CLOCK_LOCK,
	type SessionLock,
	takeSessionLock,
} from "../db/session_lock.js";
import type { ServiceDeps } from "../services/deps.js";
import { runClock } from "../services/follow_ups/clock_loop.js";
import { type RunReport, runFollowUps } from "../services/follow_ups/run.js";
import { recordClock, touchClock } from "../services/heartbeats.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";
import { serviceDeps } from "./service_deps.js";
import { stoppableWait } from "./stoppable_wait.js";

const USAGE = "usage: pnpm clock\n";

export interface ClockContext {
	deps: ServiceDeps;
	/** undefined: another clock has it. */
	lock(): Promise<SessionLock | undefined>;
	/** Default: one pass of the engine at `deps.clock`. */
	pass?: () => Promise<RunReport>;
	wait(ms: number): Promise<boolean>;
	stopped(): boolean;
	/** What to do after a lost lock. Default: start `pnpm clock` again. */
	again?: string;
	stdout(text: string): void;
	stderr(text: string): void;
}

async function underLock(
	ctx: ClockContext,
	lock: SessionLock,
): Promise<number> {
	const { deps } = ctx;
	try {
		// Before any pass: a role that may not say it ran must not work through the queue.
		await touchClock(deps);
	} catch {
		ctx.stderr(
			"clock: refusing to start: this database role may not record the clock's run; connect as the office role\n",
		);
		return 1;
	}
	ctx.stdout("clock: running, one pass a minute; every function ships off\n");
	const ended = await runClock({
		pass: ctx.pass ?? (() => runFollowUps(deps, { now: deps.clock.now() })),
		held: () => lock.held(),
		beat: (result) => recordClock(deps, result),
		wait: (ms) => ctx.wait(ms),
		stopped: () => ctx.stopped(),
		log: (line) => ctx.stdout(`${line}\n`),
	});
	if (ended === "stopped") return 0;
	ctx.stderr(
		`clock: the lock session was lost; stopping. ${ctx.again ?? "Start it again with pnpm clock"}\n`,
	);
	return 1;
}

/** `pnpm clock`: the follow-up engine by itself, one clock at a time. The engine's one sender is the local outbox. */
export async function runClockCommand(
	argv: string[],
	ctx: ClockContext,
): Promise<number> {
	if (argv.length > 0) {
		ctx.stderr(USAGE);
		return 2;
	}
	const lock = await ctx.lock();
	if (lock === undefined) {
		ctx.stderr(
			"clock: another clock is already running on this database; this one stops\n",
		);
		return 1;
	}
	try {
		return await underLock(ctx, lock);
	} finally {
		await lock.release();
	}
}

async function main(): Promise<void> {
	const env = loadEnv(process.env);
	const connectionString = env.DATABASE_URL;
	if (connectionString === undefined) {
		process.stderr.write(
			"clock: DATABASE_URL is required: two processes cannot share the embedded database\n",
		);
		process.exitCode = 1;
		return;
	}
	const logger = createLogger({ level: env.LOG_LEVEL });
	const { wait, stopped, stop } = stoppableWait();
	// A pass under way is finished and written down first.
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, stop);
	const handle = await openDatabase(
		{ ...process.env, DATABASE_MIGRATE: "off" },
		{ logger },
	);
	try {
		process.exitCode = await runClockCommand(process.argv.slice(2), {
			deps: serviceDeps(
				handle.db,
				loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH),
				env.SITE_LINK_SECRET,
			),
			lock: () =>
				takeSessionLock({ connectionString, logger }, FOLLOW_UP_CLOCK_LOCK),
			wait,
			stopped,
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("clock", refuseSchemaBehind("clock", main));
