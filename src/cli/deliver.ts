import { parseArgs } from "node:util";
import { createLogger } from "../adapters/logging/logger.js";
import type { DeliverySender } from "../adapters/messaging/port.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { type CarrierEnv, deliveryProblems } from "../config/carrier_env.js";
import { loadEnv } from "../config/env.js";
import { isDependencyFailure } from "../db/describe_failure.js";
import type { WorkerState } from "../db/schema_heartbeats.js";
import { cardlessPair, shownAddress } from "../domain/delivery/card_address.js";
import { listDeliveries } from "../services/delivery/list.js";
import { dryRun, runPass } from "../services/delivery/worker.js";
import type { ServiceDeps } from "../services/deps.js";
import { type BeatResult, recordWorker } from "../services/heartbeats.js";
import {
	approveOutboundMessage,
	listWaitingMessages,
} from "../services/owner/outbound_approval.js";
import { deliverySender, deliverySettings } from "./carrier_settings.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";
import { serviceDeps } from "./service_deps.js";

const LOOP_MS = 15_000;

const USAGE = `usage: pnpm deliver [--loop | --dry-run]
       pnpm deliver --list
       pnpm deliver --waiting
       pnpm deliver --approve <message id> --by <your name>
`;

export interface DeliverContext {
	deps: ServiceDeps;
	env: CarrierEnv;
	sender: DeliverySender;
	stdout(text: string): void;
	stderr(text: string): void;
	/** Waits before the next pass of a loop; false ends it. */
	wait(ms: number): Promise<boolean>;
}

function readArgs(argv: string[]) {
	try {
		const { values } = parseArgs({
			args: argv,
			options: {
				loop: { type: "boolean", default: false },
				"dry-run": { type: "boolean", default: false },
				list: { type: "boolean", default: false },
				waiting: { type: "boolean", default: false },
				approve: { type: "string" },
				by: { type: "string" },
			},
			strict: true,
		});
		const asked = [
			values.loop,
			values["dry-run"],
			values.list,
			values.waiting,
			values.approve !== undefined,
		].filter(Boolean).length;
		if (
			asked > 1 ||
			(values.approve === undefined) !== (values.by === undefined)
		)
			return undefined;
		return values;
	} catch {
		return undefined;
	}
}

const tally = (counts: Record<string, number>): string =>
	Object.entries(counts)
		.map(([reason, n]) => `${reason} ${n}`)
		.join(", ") || "none";

/** `off` only when all four are off, text replies included: `pnpm carrier` sends those. */
function stateOf(env: CarrierEnv): WorkerState {
	const s = deliverySettings(env);
	return s.outbound_messages || s.follow_ups || s.owner_alerts || s.text_replies
		? "on"
		: "off";
}

/** Once running, nothing waits for the word: an alert is not held back by a page's row. */
async function record(ctx: DeliverContext, result: BeatResult): Promise<void> {
	try {
		await recordWorker(ctx.deps, stateOf(ctx.env), result);
	} catch {
		ctx.stderr("deliver: heartbeat_failed\n");
	}
}

async function pass(ctx: DeliverContext): Promise<void> {
	const r = await runPass(ctx.deps, deliverySettings(ctx.env), {
		sender: ctx.sender,
		log: (event) => ctx.stderr(`deliver: ${event}\n`),
	});
	ctx.stdout(
		`deliver: sent ${r.sent}, to try again ${r.retry}, failed ${r.failed}, unknown ${r.unknown}, expired ${r.expired}, errors ${r.errors}; held: ${tally(r.held)}; blocked: ${tally(r.blocked)}\n`,
	);
	if (r.stopped)
		ctx.stderr(
			"deliver: the provider refused the key or the channel; the pass stopped\n",
		);
	await record(
		ctx,
		r.stopped ? { ok: false, kind: "provider_refused" } : { ok: true },
	);
}

/** `pnpm deliver`: sends what is waiting, or shows what would go. Off unless its settings are on. */
export async function runDeliver(
	argv: string[],
	ctx: DeliverContext,
): Promise<number> {
	const args = readArgs(argv);
	if (args === undefined) {
		ctx.stderr(USAGE);
		return 2;
	}
	if (args.waiting) {
		// m-1: an address that may be a card number, or a card in the words, is never printed.
		for (const m of await listWaitingMessages(ctx.deps)) {
			const words = cardlessPair(m.recipient_name, m.body).words;
			ctx.stdout(
				`${m.id}  ${m.channel} to ${shownAddress(m.to)}  ${m.template}\n    ${words.replace(/\s+/g, " ")}\n`,
			);
			// D-179: what the written-draft check found; such a message is approved on the desk.
			for (const flag of m.flags) ctx.stdout(`    check: ${flag.why}\n`);
		}
		return 0;
	}
	if (args.approve !== undefined && args.by !== undefined) {
		const done = await approveOutboundMessage(ctx.deps, {
			message_id: args.approve,
			by: args.by,
		});
		if (!done.ok) {
			ctx.stderr(`deliver: not approved (${done.error.code})\n`);
			if (done.error.code === "flagged")
				ctx.stderr(
					`deliver: ${done.error.reasons.join(" ")} Approve it on the approvals page or the phone, where this is shown with it.\n`,
				);
			return 1;
		}
		ctx.stdout(`deliver: approved ${done.value.message_id}\n`);
		return 0;
	}
	if (args.list) {
		for (const row of await listDeliveries(ctx.deps))
			ctx.stdout(
				`${row.created_at.toISOString()}  ${row.source}  ${row.channel}  ${row.state}${row.error_code === null ? "" : ` (${row.error_code})`}  ${row.id}\n`,
			);
		return 0;
	}
	if (args["dry-run"]) {
		for (const problem of deliveryProblems(ctx.env))
			ctx.stdout(`deliver: would refuse to send: ${problem}\n`);
		const lines = await dryRun(ctx.deps, deliverySettings(ctx.env));
		for (const line of lines)
			ctx.stdout(
				`would ${line.would}  ${line.source}  ${line.source_id}${line.reason === null ? "" : `  ${line.reason}`}\n`,
			);
		ctx.stdout(`deliver: dry run, ${lines.length} looked at, nothing sent\n`);
		return 0;
	}
	const problems = deliveryProblems(ctx.env);
	if (problems.length > 0) {
		for (const problem of problems)
			ctx.stderr(`deliver: refusing to send. ${problem}\n`);
		return 1;
	}
	try {
		// Before anything is sent: the pages say "nothing is sent" until a worker says otherwise.
		await recordWorker(ctx.deps, stateOf(ctx.env));
	} catch {
		ctx.stderr(
			"deliver: refusing to send. Its state cannot be recorded; run pnpm db:migrate and pnpm db:grant-runtime as the owner role\n",
		);
		return 1;
	}
	if (!args.loop) {
		await pass(ctx);
		return 0;
	}
	do {
		try {
			await pass(ctx);
		} catch (error) {
			// The database is away: nothing was sent that is not on record. Tried again.
			ctx.stderr("deliver: pass_failed\n");
			await record(ctx, {
				ok: false,
				kind: isDependencyFailure(error) ? "database" : "unexpected",
			});
		}
	} while (await ctx.wait(LOOP_MS));
	return 0;
}

async function main(): Promise<void> {
	const env = loadEnv(process.env);
	if (env.DATABASE_URL === undefined) {
		process.stderr.write(
			"deliver: DATABASE_URL is required: the embedded database belongs to the brain's process\n",
		);
		process.exitCode = 1;
		return;
	}
	const logger = createLogger({ level: env.LOG_LEVEL });
	const handle = await openDatabase(
		{ ...process.env, DATABASE_MIGRATE: "off" },
		{ logger },
	);
	let stopped = false;
	let wake: (() => void) | undefined;
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, () => {
			// A message being sent is finished and written down first.
			stopped = true;
			wake?.();
		});
	try {
		process.exitCode = await runDeliver(process.argv.slice(2), {
			deps: serviceDeps(
				handle.db,
				loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH),
				env.SITE_LINK_SECRET,
			),
			env,
			sender: deliverySender(env),
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
			wait: async (ms) => {
				if (stopped) return false;
				await new Promise<void>((done) => {
					const timer = setTimeout(done, ms);
					wake = () => {
						clearTimeout(timer);
						done();
					};
				});
				return !stopped;
			},
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("deliver", refuseSchemaBehind("deliver", main));
