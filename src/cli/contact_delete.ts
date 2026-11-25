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
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import type { ServiceDeps } from "../services/deps.js";
import { previewContactDeletion } from "../services/inspection.js";
import {
	type DeletionCounts,
	deleteContactData,
} from "../services/retention.js";
import { sweepPhotos } from "../services/website/photos.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { photoLine } from "./photo_sweep.js";
import { runCli } from "./run_cli.js";
import { DEFAULT_SPOOL_DIR } from "./spool_replay.js";

export interface ContactDeleteContext {
	deps: ServiceDeps;
	/** Where photos are kept: the files of erased leads are removed at once. */
	photos?: PhotoStore;
	/** Outage spool directory to check for un-replayed records. */
	spoolDir?: string;
	/** The job photo folder: files of removed photos go with a confirmed run. */
	job_photos?: JobPhotoStore;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE = "usage: pnpm contact:delete --contact-id <uuid> [--confirm]\n";

function countLines(counts: DeletionCounts): string {
	return Object.entries(counts)
		.map(([name, n]) => `  ${name.padEnd(20)} ${n}\n`)
		.join("");
}

/** `pnpm contact:delete`: dry run unless --confirm (R-21). Prints counts only, never contact data. */
export async function runContactDelete(
	argv: string[],
	ctx: ContactDeleteContext,
): Promise<number> {
	let contactId: string;
	let confirm: boolean;
	try {
		const { values } = parseArgs({
			args: argv,
			options: {
				"contact-id": { type: "string" },
				confirm: { type: "boolean", default: false },
			},
			strict: true,
		});
		if (values["contact-id"] === undefined) throw new Error("missing");
		contactId = values["contact-id"];
		confirm = values.confirm === true;
	} catch {
		ctx.stderr(USAGE);
		return 2;
	}
	const result = confirm
		? await deleteContactData(ctx.deps, contactId, "admin")
		: await previewContactDeletion(ctx.deps, contactId);
	if (!result.ok) {
		ctx.stderr(
			result.error.code === "already_deleted"
				? "contact:delete: contact was already deleted.\n"
				: "contact:delete: no such contact.\n",
		);
		return 1;
	}
	if (confirm) {
		ctx.stdout(
			`contact:delete: deleted personal data. Counts:\n${countLines(result.value)}`,
		);
		await sweep(ctx);
		await photoLine(ctx, "contact:delete");
	} else {
		ctx.stdout(
			`contact:delete: dry run, nothing changed. Would delete or blank:\n${countLines(result.value)}Re-run with --confirm to apply. This cannot be undone.\n`,
		);
	}
	await warnAboutSpool(ctx);
	return 0;
}

/** The erase removed the rows; the files they named go now. A failure is said, not hidden. */
async function sweep(ctx: ContactDeleteContext): Promise<void> {
	if (ctx.photos === undefined) return;
	try {
		const removed = await sweepPhotos(ctx.deps, ctx.photos);
		if (removed > 0)
			ctx.stdout(`contact:delete: removed ${removed} photo file(s).\n`);
	} catch {
		ctx.stderr(
			"contact:delete: warning: photo files could not be removed; run this again or check PHOTO_DIR by hand.\n",
		);
	}
}

/** Un-replayed spool records are outside the deletion until `pnpm spool:replay` imports them. Prints the count only. */
async function warnAboutSpool(ctx: ContactDeleteContext): Promise<void> {
	const dir = ctx.spoolDir ?? DEFAULT_SPOOL_DIR;
	try {
		const { records } = await new FileLeadSpool(dir).readPending();
		if (records.length > 0) {
			ctx.stdout(
				`contact:delete: warning: ${records.length} un-replayed spool record(s) in ${dir} are not covered by this deletion. Run pnpm spool:replay, then check this contact again.\n`,
			);
		}
	} catch {
		ctx.stderr(
			`contact:delete: warning: could not read the spool in ${dir}; check it by hand before relying on this deletion.\n`,
		);
	}
}

async function main(): Promise<void> {
	// DR-7: an offline command, under the maintenance limits.
	const handle = await openDatabase(process.env, { profile: "batch" });
	try {
		process.exitCode = await runContactDelete(process.argv.slice(2), {
			spoolDir: process.env.SPOOL_DIR || DEFAULT_SPOOL_DIR,
			photos: new FilePhotoStore(process.env.PHOTO_DIR || "var/photos"),
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH),
			},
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
	await runCli("contact:delete", refuseSchemaBehind("contact:delete", main));
