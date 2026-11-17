import { parseArgs } from "node:util";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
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
			"spool:replay: the spool file changed during replay, or another replay or purge is rewriting it, so compaction was skipped; run again.\n",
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

async function main(): Promise<void> {
	const handle = await openDatabase();
	try {
		process.exitCode = await runSpoolReplay(process.argv.slice(2), {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH),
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
