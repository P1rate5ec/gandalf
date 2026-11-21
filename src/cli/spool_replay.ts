import { parseArgs } from "node:util";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import type { SpoolLockHolder } from "../adapters/spool/port.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import type { ServiceDeps } from "../services/deps.js";
import { replaySpool } from "../services/spool_replay.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";

export const DEFAULT_SPOOL_DIR = "var/spool";
/**
 * Sweep SB-1 fix round 1 (review SBR-3): `pnpm chat`'s own spool directory. Chat is a simulated
 * call; it never opens the brain's spool directory (it ignores SPOOL_DIR) and takes no lock.
 * Its records, if any, are replayed with `pnpm spool:replay --dir var/spool-chat`.
 */
export const CHAT_SPOOL_DIR = "var/spool-chat";

export interface SpoolReplayContext {
	deps: ServiceDeps;
	defaultDir?: string;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE = "usage: pnpm spool:replay [--dir <path>]\n";

/** `pnpm spool:replay` (R-13): exit 1 when any line was corrupt or any record failed, after replaying the good ones. */
export async function runSpoolReplay(
	argv: string[],
	ctx: SpoolReplayContext,
): Promise<number> {
	let dir: string;
	try {
		const { values } = parseArgs({
			args: argv,
			options: { dir: { type: "string" } },
			strict: true,
		});
		dir = values.dir ?? ctx.defaultDir ?? DEFAULT_SPOOL_DIR;
	} catch {
		ctx.stderr(USAGE);
		return 2;
	}
	const report = await replaySpool(new FileLeadSpool(dir), ctx.deps);
	ctx.stdout(
		`spool:replay: replayed ${report.imported}, skipped ${report.already_imported} (already imported), failed ${report.failed.length}, corrupt lines ${report.corrupt_lines.length}, removed from spool file ${report.compacted}\n`,
	);
	if (report.compaction_skipped) {
		ctx.stderr(
			report.compaction_lock === undefined
				? "spool:replay: the spool file changed during replay, or another replay or purge is rewriting it, so compaction was skipped; run again.\n"
				: `spool:replay: compaction was skipped: ${describeLock(report.compaction_lock, ctx.deps.clock.now())}. Records a held file keeps were still replayed. If that process is gone, see the runbook (a stale spool rewrite lock).\n`,
		);
	}
	for (const line of report.corrupt_lines) {
		ctx.stderr(
			`spool:replay: corrupt line ${line.line_number}: ${line.reason}\n`,
		);
	}
	for (const item of report.failed) {
		ctx.stderr(
			`spool:replay: record ${item.spool_id} failed (${item.error_class}${item.code !== undefined ? `, ${item.code}` : ""}${item.call_id !== undefined ? `, call ${item.call_id}` : ""})\n`,
		);
	}
	return report.corrupt_lines.length > 0 || report.failed.length > 0 ? 1 : 0;
}

/** OP-14c: the lock's holder and age for the operator (host and pid only; no caller data). */
function describeLock(holder: SpoolLockHolder, now: Date): string {
	const who = holder.readable
		? `the rewrite lock is held by pid ${holder.pid} on host ${holder.host}`
		: "the rewrite lock cannot be read";
	if (holder.taken_at === undefined) return who;
	const minutes = Math.max(
		0,
		Math.floor((now.getTime() - holder.taken_at.getTime()) / 60_000),
	);
	const days = Math.floor(minutes / 1440);
	const age =
		days > 0 ? `${days} days (${minutes} minutes)` : `${minutes} minutes`;
	return `${who}, taken ${age} ago at ${holder.taken_at.toISOString()}`;
}

async function main(): Promise<void> {
	// W3 2a (T2A-15): read before the database is opened or migrated, so a business
	// configuration that cannot be loaded stops the command with nothing touched.
	const config = loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH);
	const handle = await openDatabase();
	try {
		process.exitCode = await runSpoolReplay(process.argv.slice(2), {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config,
			},
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("spool:replay", refuseSchemaBehind("spool:replay", main));
