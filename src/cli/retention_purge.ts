import { parseArgs } from "node:util";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	previewExpiredTranscripts,
	purgeExpiredTranscripts,
} from "../services/retention.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";

export interface RetentionPurgeContext {
	deps: ServiceDeps;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE = "usage: pnpm retention:purge [--confirm]\n";

/** `pnpm retention:purge` (R-21): dry run unless --confirm. Prints counts only, never transcript text. */
export async function runRetentionPurge(
	argv: string[],
	ctx: RetentionPurgeContext,
): Promise<number> {
	let confirm: boolean;
	try {
		const { values } = parseArgs({
			args: argv,
			options: { confirm: { type: "boolean", default: false } },
			strict: true,
		});
		confirm = values.confirm === true;
	} catch {
		ctx.stderr(USAGE);
		return 2;
	}
	const now = ctx.deps.clock.now();
	const days = ctx.deps.config.retention.transcript_days;
	if (confirm) {
		const result = await purgeExpiredTranscripts(ctx.deps, now);
		ctx.stdout(
			`retention:purge: blanked ${result.turns} transcript turns of calls started before ${result.cutoff.toISOString()} (retention.transcript_days ${days} days).\n`,
		);
		return 0;
	}
	const preview = await previewExpiredTranscripts(ctx.deps, now);
	ctx.stdout(
		`retention:purge: dry run, nothing changed. Would blank ${preview.turns} transcript turns across ${preview.calls} calls started before ${preview.cutoff.toISOString()} (retention.transcript_days ${days} days).\nRe-run with --confirm to apply. This cannot be undone.\n`,
	);
	return 0;
}

async function main(): Promise<void> {
	const handle = await openDatabase();
	try {
		process.exitCode = await runRetentionPurge(process.argv.slice(2), {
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

if (isDirectRun(import.meta.url)) await runCli("retention:purge", main);
