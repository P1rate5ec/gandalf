import { parseArgs } from "node:util";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { FilePhotoStore } from "../adapters/lead_photos/file_store.js";
import type { PhotoStore } from "../adapters/lead_photos/port.js";
import {
	DEFAULT_PHOTO_DIR,
	FolderPhotoStore,
} from "../adapters/photos/folder.js";
import type { PhotoStore as JobPhotoStore } from "../adapters/photos/port.js";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import type { LeadSpool } from "../adapters/spool/port.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { recordAudit } from "../services/audit.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	previewExpiredTranscripts,
	purgeExpiredTranscripts,
} from "../services/retention.js";
import {
	type AgePurgeResult,
	previewExpiredPersonalData,
	purgeExpiredPersonalData,
} from "../services/retention_age.js";
import {
	previewOldReviews,
	purgeOldReviews,
} from "../services/reviews/retention.js";
import { sweepPhotos } from "../services/website/photos.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { photoLine } from "./photo_sweep.js";
import { runCli } from "./run_cli.js";
import { DEFAULT_SPOOL_DIR } from "./spool_replay.js";

export interface RetentionPurgeContext {
	deps: ServiceDeps;
	spool?: LeadSpool;
	photos?: PhotoStore;
	/** The job photo folder: files of removed photos go with a confirmed run. */
	job_photos?: JobPhotoStore;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE =
	"usage: pnpm retention:purge [--confirm]\nRun it first without --confirm: that dry run only counts and changes nothing.\n";
const MS_PER_DAY = 86_400_000;

/**
 * `pnpm retention:purge` (R-21, O-6): dry run unless --confirm. Expires transcripts,
 * call data, inactive contacts, closed records and imported spool records. Prints
 * counts, dates and day counts only, never record text. The only way to run the age
 * purge: nothing schedules it or runs it at start-up.
 */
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
	// Task 8 (review I-1): a call waiting in the spool is not in `calls` yet, so the
	// keep test cannot see it. --confirm refuses before its first write.
	const refusal = await spoolRefusal(ctx.spool);
	if (confirm && refusal !== null) {
		ctx.stderr(
			`retention:purge: refused: ${refusal.reason}.${refusal.advice} Nothing was changed.\n`,
		);
		return 1;
	}
	const now = ctx.deps.clock.now();
	const days = ctx.deps.config.retention.transcript_days;
	let age: AgePurgeResult;
	if (confirm) {
		const result = await purgeExpiredTranscripts(ctx.deps, now);
		ctx.stdout(
			`retention:purge: blanked ${result.turns} transcript turns of calls started before ${result.cutoff.toISOString()} (retention.transcript_days ${days} days).\n`,
		);
		age = await purgeExpiredPersonalData(ctx.deps, now);
	} else {
		const preview = await previewExpiredTranscripts(ctx.deps, now);
		ctx.stdout(
			`retention:purge: dry run, nothing changed. Would blank ${preview.turns} transcript turns across ${preview.calls} calls started before ${preview.cutoff.toISOString()} (retention.transcript_days ${days} days).\nRe-run with --confirm to apply. This cannot be undone.\n`,
		);
		age = await previewExpiredPersonalData(ctx.deps, now);
	}
	ctx.stdout(ageLines(age, confirm, ctx.deps.config.retention));
	await reviewsLine(ctx, confirm);
	if (confirm) await photoLine(ctx, "retention:purge");
	await purgeSpool(ctx, age.call_cutoff, now, confirm);
	if (confirm && ctx.photos !== undefined)
		ctx.stdout(
			`retention:purge: photos: removed ${await sweepPhotos(ctx.deps, ctx.photos)} file(s) of erased or expired leads.\n`,
		);
	if (refusal !== null) {
		ctx.stderr(
			`retention:purge: warning: --confirm would refuse: ${refusal.reason}.\n`,
		);
	}
	return 0;
}

/** FL-310 (D-184): Google reviews kept here go by age. Counts and a date only, never a name or words. */
async function reviewsLine(
	ctx: RetentionPurgeContext,
	confirm: boolean,
): Promise<void> {
	const days = ctx.deps.config.retention.review_days;
	const r = confirm
		? await purgeOldReviews(ctx.deps)
		: await previewOldReviews(ctx.deps);
	if (confirm && r.reviews + r.replies > 0)
		await recordAudit(ctx.deps.db, {
			actor_type: "system",
			action: "reviews_expired",
			data: {
				reviews: r.reviews,
				replies: r.replies,
				cutoff: r.cutoff.toISOString(),
			},
			at: ctx.deps.clock.now(),
		});
	ctx.stdout(
		`retention:purge: Google reviews last changed before ${r.cutoff.toISOString()} (retention.review_days ${days} days): ${confirm ? "removed" : "would remove"} ${r.reviews} reviews and ${r.replies} replies kept with them.\n`,
	);
}

/** Why --confirm must not run: no spool to check, or calls in it not yet imported; null when clear. Reads only. */
async function spoolRefusal(
	spool: LeadSpool | undefined,
): Promise<{ reason: string; advice: string } | null> {
	if (spool === undefined) {
		return {
			reason:
				"no spool is configured (SPOOL_DIR), so calls waiting to be imported cannot be checked",
			advice: "",
		};
	}
	const pending = await spool.readPending();
	const records = pending.records.length;
	const unreadable = pending.corrupt_lines.length;
	if (records === 0 && unreadable === 0) return null;
	return {
		reason: `${records} spool records have not been imported and ${unreadable} lines are unreadable`,
		advice: " Run pnpm spool:replay first.",
	};
}

function ageLines(
	r: AgePurgeResult,
	confirm: boolean,
	retention: { transcript_days: number; record_days: number },
): string {
	const c = r.counts;
	const s = r.skipped;
	const callData = confirm
		? `calls ${c.calls}, tool invocations ${c.tool_invocations}, pending actions ${c.pending_actions}.`
		: `would blank ${c.calls} call records, ${c.tool_invocations} tool invocations, ${c.pending_actions} pending actions.`;
	const records = confirm
		? `contacts ${c.contacts}, call numbers ${c.call_numbers}, leads ${c.leads}, tasks ${c.tasks}, appointments ${c.appointments}, product requests ${c.product_requests}, messages ${c.outbound_messages}.`
		: `would remove ${c.contacts} contacts and up to ${c.call_numbers} call numbers, ${c.leads} leads, ${c.tasks} tasks, ${c.appointments} appointments, ${c.product_requests} product requests, ${c.outbound_messages} messages.`;
	return [
		`retention:purge: call data before ${r.call_cutoff.toISOString()} (retention.transcript_days ${retention.transcript_days} days): ${callData}`,
		`retention:purge: records inactive since ${r.record_cutoff.toISOString()} (retention.record_days ${retention.record_days} days): ${records}`,
		`retention:purge: skipped: ${s.contacts_with_open_work} inactive contacts with open work, ${s.not_terminal} open or pending records, ${s.kept_contact} records of kept contacts${confirm ? `, ${s.became_active} contacts that became active during the run` : ""}.`,
		"",
	].join("\n");
}

/** Imported spool records expire with call data; records never imported are only counted. */
async function purgeSpool(
	ctx: RetentionPurgeContext,
	cutoff: Date,
	now: Date,
	confirm: boolean,
): Promise<void> {
	const spool = ctx.spool;
	if (spool?.purgeOlderThan === undefined) {
		ctx.stderr(
			"retention:purge: warning: no spool configured; spool files were not checked.\n",
		);
		return;
	}
	const p = await spool.purgeOlderThan(cutoff, { dry_run: !confirm });
	const removed = confirm
		? `removed ${p.removed_replayed}`
		: `would remove ${p.removed_replayed}`;
	const oldest =
		p.kept_unreplayed === 0 || p.oldest_unreplayed_at === null
			? ""
			: ` (oldest ${p.oldest_unreplayed_at}, ${Math.floor((now.getTime() - Date.parse(p.oldest_unreplayed_at)) / MS_PER_DAY)} days old)`;
	ctx.stdout(
		`retention:purge: spool: ${removed} imported records before ${cutoff.toISOString()}; kept ${p.kept_unreplayed} records never imported${oldest} and ${p.corrupt_kept} unreadable lines. Run pnpm spool:replay to import them.\n`,
	);
	if (p.skipped) {
		ctx.stderr(
			"retention:purge: the spool file changed while it was being purged, so it was not rewritten; run again.\n",
		);
	}
}

async function main(): Promise<void> {
	// DR-7: an offline command, under the maintenance limits.
	const handle = await openDatabase(process.env, { profile: "batch" });
	try {
		process.exitCode = await runRetentionPurge(process.argv.slice(2), {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH),
			},
			photos: new FilePhotoStore(process.env.PHOTO_DIR || "var/photos"),
			spool: new FileLeadSpool(process.env.SPOOL_DIR || DEFAULT_SPOOL_DIR),
			job_photos: new FolderPhotoStore(
				process.env.JOB_PHOTO_DIR || DEFAULT_PHOTO_DIR,
			),
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("retention:purge", refuseSchemaBehind("retention:purge", main));
