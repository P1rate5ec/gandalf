import { parseArgs } from "node:util";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	acknowledgeOwnerAlert,
	listOwnerAlerts,
	type OwnerAlertRow,
} from "../services/owner/owner_alerts.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";

export interface OwnerAlertsContext {
	deps: ServiceDeps;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE =
	"usage: pnpm alerts [--all]\n       pnpm alerts --ack <alert id> --by <your name>\n";

function line(row: OwnerAlertRow): string {
	const seen =
		row.acknowledgedAt === null
			? "waiting"
			: `acknowledged by ${row.acknowledgedBy} at ${row.acknowledgedAt.toISOString()}`;
	return `${row.id}  ${row.kind}  ${row.createdAt.toISOString()}  ${row.status} (not sent by this system)  ${seen}  call ${row.callId}  task ${row.taskId}\n`;
}

interface Request {
	all: boolean;
	ack?: string;
	by?: string;
}

function readArgs(argv: string[]): Request | undefined {
	try {
		const { values } = parseArgs({
			args: argv,
			options: {
				all: { type: "boolean", default: false },
				ack: { type: "string" },
				by: { type: "string" },
			},
			strict: true,
		});
		if ((values.ack === undefined) !== (values.by === undefined))
			return undefined;
		return {
			all: values.all === true,
			...(values.ack === undefined ? {} : { ack: values.ack }),
			...(values.by === undefined ? {} : { by: values.by }),
		};
	} catch {
		return undefined;
	}
}

/** `pnpm alerts`: what is waiting for the owner, and the acknowledgement of one. No caller data. */
export async function runOwnerAlerts(
	argv: string[],
	ctx: OwnerAlertsContext,
): Promise<number> {
	const request = readArgs(argv);
	if (request === undefined) {
		ctx.stderr(USAGE);
		return 2;
	}
	if (request.ack !== undefined && request.by !== undefined) {
		const done = await acknowledgeOwnerAlert(ctx.deps, {
			alert_id: request.ack,
			by: request.by,
		});
		if (!done.ok) {
			ctx.stderr(
				done.error.code === "no_name"
					? "alerts: --by needs a name.\n"
					: "alerts: no such alert.\n",
			);
			return 1;
		}
		ctx.stdout(
			done.value.first
				? "alerts: acknowledged. The urgent task stays open.\n"
				: "alerts: it was already acknowledged.\n",
		);
		return 0;
	}
	const rows = await listOwnerAlerts(ctx.deps, {
		unacknowledged: !request.all,
	});
	if (rows.length === 0) ctx.stdout("No alerts waiting.\n");
	for (const row of rows) ctx.stdout(line(row));
	return 0;
}

async function main(): Promise<void> {
	const handle = await openDatabase(process.env, { profile: "batch" });
	try {
		process.exitCode = await runOwnerAlerts(process.argv.slice(2), {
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
	await runCli("alerts", refuseSchemaBehind("alerts", main));
