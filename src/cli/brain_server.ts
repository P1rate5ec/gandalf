import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { createLogger } from "../adapters/logging/logger.js";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import type { SpoolStartLock } from "../adapters/spool/start_lock.js";
import {
	type BusinessConfig,
	DEFAULT_BUSINESS_CONFIG_PATH,
} from "../config/business.js";
import { type Env, type EnvWith, loadEnv } from "../config/env.js";
import { parseEmergencyLexicon } from "../domain/safety/index.js";
import { buildBrainApp } from "../http/brain/app.js";
import {
	CaptureWork,
	releaseAfterLastWrite,
} from "../http/brain/spool_lock_release.js";
import {
	loadCallConfig,
	prepareServices,
	SchedulingNotReady,
} from "../services/config_audit.js";
import { createPublicToolRegistry } from "../tools/public/index.js";
import { takeBrainSpoolLock } from "./brain_spool_lock.js";
import { describeMissing, resolveLiveModel } from "./live_model.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { flushAndExit, runCli } from "./run_cli.js";
import { closeAfterFailedStart } from "./server_start.js";
import { DEFAULT_SPOOL_DIR } from "./spool_replay.js";

const LEXICON_URL = new URL(
	"../../references/emergency_lexicon.yaml",
	import.meta.url,
);

export function loadEmergencyLexicon() {
	const parsed = parseEmergencyLexicon(readFileSync(LEXICON_URL, "utf8"));
	if (!parsed.ok) throw new Error(`emergency lexicon: ${parsed.error.message}`);
	return parsed.value;
}

/** A live brain needs a real model; the scripted one is for tests and the simulator only. */
export function brainStartupProblem(env: Env): string | undefined {
	const live = resolveLiveModel(env as unknown as Record<string, string>);
	if (live.ok) return undefined;
	return `brain: refusing to start. A live brain needs a real model provider (the scripted model is only for tests and the simulator). Missing: ${live.missing.join("; ")}.`;
}

/**
 * W3 2a (W3P-5): a start refused because scheduling is enabled prints its one fixed line and
 * exits 1 at once. `runCli` alone would print the error's class and never its message. `main`
 * decides the refusal before it takes the spool lock or opens the database (review T2A-3), so
 * there is nothing to close or release here. Any other failure is passed on.
 */
export function refuseSchedulingNotReady(
	main: () => Promise<void>,
	stderr: (text: string) => void = (text) => process.stderr.write(text),
	exit: (code: number) => Promise<void> = flushAndExit,
): () => Promise<void> {
	return async () => {
		try {
			await main();
		} catch (error) {
			if (!(error instanceof SchedulingNotReady)) throw error;
			stderr(`brain: refusing to start. ${error.message}\n`);
			await exit(1);
		}
	};
}

/** `pnpm brain`: the public brain HTTP API. Binds to BRAIN_HOST (default 127.0.0.1) on BRAIN_PORT (default 4300). */
async function main(): Promise<void> {
	const env = loadEnv(process.env, { required: ["BRAIN_API_TOKEN"] });
	const problem = brainStartupProblem(env);
	if (problem !== undefined) {
		process.stderr.write(`${problem}\n`);
		process.exitCode = 1;
		return;
	}
	const live = resolveLiveModel(process.env);
	if (!live.ok) {
		process.stderr.write(`${describeMissing(live.missing)}\n`);
		process.exitCode = 1;
		return;
	}
	const logger = createLogger({ level: env.LOG_LEVEL });
	// W3 2a (T2A-3): the business configuration is loaded and the scheduling refusal decided here,
	// before the spool directory is made or checked, the lock taken or the database opened. A refusal
	// (SchedulingNotReady) or a configuration that cannot be loaded (ConfigError) leaves nothing
	// behind; each prints its one line (refuseSchedulingNotReady, runCli) and exits 1.
	const config = loadCallConfig({
		config_path: DEFAULT_BUSINESS_CONFIG_PATH,
		serves_real_calls: true,
		warn: (line) => logger.warn({ event: "business_config_warning" }, line),
	});
	const spool = new FileLeadSpool(process.env.SPOOL_DIR || DEFAULT_SPOOL_DIR);
	const spoolProblem = await spool.startupProblem();
	if (spoolProblem !== undefined) {
		process.stderr.write(`brain: refusing to start. ${spoolProblem}\n`);
		process.exitCode = 1;
		return;
	}
	// SB-1: one brain per spool directory; a second is refused here, before it listens.
	const spoolLock = await takeBrainSpoolLock(spool, {
		stderr: (text) => process.stderr.write(text),
		logger,
	});
	if (spoolLock === undefined) {
		process.exitCode = 1;
		return;
	}
	// SB-1 r2 C1: the app's capture work, so a failed start's release follows the close's rule.
	const work = new CaptureWork();
	try {
		await serve(env, live, spool, spoolLock, work, logger, config);
	} catch (error) {
		// A start that failed releases the lock once nothing of this process can still write to
		// the spool (SBR-2, C1; bounded, else kept). After the app's close released it, nothing.
		await releaseAfterLastWrite(
			{ spool, spool_lock: spoolLock, capture_work: work },
			logger,
		);
		throw error;
	}
}

async function serve(
	env: EnvWith<"BRAIN_API_TOKEN">,
	live: Extract<ReturnType<typeof resolveLiveModel>, { ok: true }>,
	spool: FileLeadSpool,
	spoolLock: SpoolStartLock,
	work: CaptureWork,
	logger: ReturnType<typeof createLogger>,
	checkedConfig: BusinessConfig,
): Promise<void> {
	const handle = await openDatabase(process.env, { logger });
	// DR2-1: a start-up failure after the database opened (a taken port, say) closes the app
	// and the database before the error reaches runCli, so the process can exit.
	let app: ReturnType<typeof buildBrainApp> | undefined;
	try {
		// W3 2a: the coercion audit, before the brain listens; it takes only the checked configuration.
		const services = await prepareServices({
			db: handle.db,
			clock: new SystemClock(),
			ids: new RandomIdGenerator(),
			config: checkedConfig,
			warn: (line) => logger.warn({ event: "business_config_warning" }, line),
		});
		const started = buildBrainApp({
			services,
			llm: live.client,
			registry: createPublicToolRegistry(),
			lexicon: loadEmergencyLexicon(),
			spool,
			api_token: env.BRAIN_API_TOKEN,
			logger,
			monotonic_ms: () => performance.now(),
			llm_timeout_ms: env.LLM_TIMEOUT_MS,
			reply_judge: live.reply_judge,
			reply_judge_timeout_ms: env.REPLY_JUDGE_TIMEOUT_MS,
			spool_lock: spoolLock, // SB-1: released on the app's close path
			capture_work: work,
		});
		app = started;
		let stopping = false;
		const shutdown = async (signal: string): Promise<void> => {
			if (stopping) return;
			stopping = true;
			logger.info({ event: "brain_shutdown", signal });
			// Closing the app ends every live session (end reason internal_failure) before the database closes.
			await started.close();
			await handle.close();
		};
		for (const signal of ["SIGINT", "SIGTERM"] as const) {
			process.once(signal, () => {
				void shutdown(signal).then(() => process.exit(0));
			});
		}
		const url = await started.listen({
			host: env.BRAIN_HOST,
			port: env.BRAIN_PORT,
		});
		logger.info({ event: "brain_listening", url, driver: handle.driver });
	} catch (error) {
		await closeAfterFailedStart(app, handle);
		throw error;
	}
}

if (isDirectRun(import.meta.url))
	await runCli(
		"brain",
		refuseSchemaBehind("brain", refuseSchedulingNotReady(main)),
	);
