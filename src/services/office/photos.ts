import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import type { PhotoStore } from "../../adapters/photos/port.js";
import { jobPhotos, jobs } from "../../db/schema.js";
import {
	MAX_PHOTO_BYTES,
	PHOTO_MEDIA,
	type PhotoMediaType,
	photoMediaType,
} from "../../domain/office/photo_bytes.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import {
	PHOTO_STAGES,
	type PhotoStage,
} from "../../domain/office/vocabulary.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";

/*
 * A job's photos: the file in a folder of this computer under a random name, the rest in a
 * row. The bytes decide what it is. Served only behind the inspection login; a removed photo
 * is served no more and its file goes with the next sweep.
 */

export interface PhotoView {
	readonly id: string;
	readonly job_id: string;
	readonly stage: PhotoStage;
	readonly caption: string | null;
	readonly media_type: PhotoMediaType;
	readonly bytes: number;
	readonly created_at: Date;
	readonly is_seeded: boolean;
}

const view = (row: typeof jobPhotos.$inferSelect): PhotoView => ({
	id: row.id,
	job_id: row.jobId,
	stage: row.stage as PhotoStage,
	caption: row.caption,
	media_type: row.mediaType as PhotoMediaType,
	bytes: row.bytes,
	created_at: row.createdAt,
	is_seeded: row.isSeeded,
});

export async function photosOfJob(
	deps: ServiceDeps,
	job_id: string,
): Promise<PhotoView[]> {
	if (!isUuid(job_id)) return [];
	const rows = await deps.db
		.select()
		.from(jobPhotos)
		.where(and(eq(jobPhotos.jobId, job_id), isNull(jobPhotos.removedAt)))
		.orderBy(desc(jobPhotos.createdAt), desc(jobPhotos.id))
		.limit(500);
	return rows.map(view);
}

const captionOf = (caption: string): OwnerResult<string | null> => {
	const text = caption.trim();
	if (text === "") return done(null);
	const problem = textProblem("caption", text, 300);
	return problem === undefined
		? done(text)
		: refuse("invalid_input", `${problem}.`);
};

export async function addPhoto(
	deps: ServiceDeps,
	store: PhotoStore,
	input: {
		job_id: string;
		stage: string;
		caption: string;
		bytes: Uint8Array;
	},
): Promise<OwnerResult<{ photo_id: string; job_id: string }>> {
	const { bytes } = input;
	if (!(PHOTO_STAGES as readonly string[]).includes(input.stage))
		return refuse(
			"invalid_input",
			`The stage is one of ${PHOTO_STAGES.join(", ")}.`,
		);
	const caption = captionOf(input.caption);
	if (!caption.ok) return caption;
	if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES)
		return refuse("invalid_input", "A photo is at most 8 MB.");
	const media = photoMediaType(bytes);
	if (media === undefined)
		return refuse("invalid_input", "That file is no JPEG, PNG or WebP photo.");
	if (!isUuid(input.job_id))
		return refuse("not_found", "There is no such job.");
	const [job] = await deps.db
		.select({ id: jobs.id })
		.from(jobs)
		.where(eq(jobs.id, input.job_id));
	if (job === undefined) return refuse("not_found", "There is no such job.");
	const name = `${randomBytes(16).toString("hex")}.${PHOTO_MEDIA[media]}`;
	await store.put(name, bytes);
	const id = deps.ids.uuid();
	try {
		await inTransaction(deps, async (tx) => {
			await tx.insert(jobPhotos).values({
				id,
				jobId: job.id,
				fileName: name,
				mediaType: media,
				bytes: bytes.length,
				contentSha256: createHash("sha256").update(bytes).digest("hex"),
				caption: caption.value,
				stage: input.stage,
				createdAt: deps.clock.now(),
			});
			await auditOwner(tx, deps, "job_photo_added", "job_photo", id, {
				stage: input.stage,
			});
		});
	} catch (error) {
		/* No row points at it: the file must not stay behind. */
		await store.remove(name).catch(() => false);
		throw error;
	}
	return done({ photo_id: id, job_id: job.id });
}

/** The bytes of a photo that is still shown, exactly as they were stored. */
export async function readPhoto(
	deps: ServiceDeps,
	store: PhotoStore,
	id: string,
): Promise<{ media_type: PhotoMediaType; bytes: Uint8Array } | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(jobPhotos)
		.where(and(eq(jobPhotos.id, id), isNull(jobPhotos.removedAt)));
	if (row === undefined) return undefined;
	const bytes = await store.read(row.fileName);
	if (
		bytes === undefined ||
		createHash("sha256").update(bytes).digest("hex") !== row.contentSha256
	)
		return undefined;
	return { media_type: row.mediaType as PhotoMediaType, bytes };
}

export async function describePhoto(
	deps: ServiceDeps,
	input: { photo_id: string; stage: string; caption: string },
): Promise<OwnerResult<{ photo_id: string }>> {
	if (!(PHOTO_STAGES as readonly string[]).includes(input.stage))
		return refuse(
			"invalid_input",
			`The stage is one of ${PHOTO_STAGES.join(", ")}.`,
		);
	const caption = captionOf(input.caption);
	if (!caption.ok) return caption;
	if (!isUuid(input.photo_id))
		return refuse("not_found", "There is no such photo.");
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.update(jobPhotos)
			.set({ stage: input.stage, caption: caption.value })
			.where(and(eq(jobPhotos.id, input.photo_id), isNull(jobPhotos.removedAt)))
			.returning({ id: jobPhotos.id });
		if (row === undefined)
			return refuse("not_found", "There is no such photo.");
		await auditOwner(tx, deps, "job_photo_described", "job_photo", row.id, {
			stage: input.stage,
		});
		return done({ photo_id: row.id });
	});
}

/** Out of view at once; the file goes with the sweep. */
export async function removePhoto(
	deps: ServiceDeps,
	input: { photo_id: string },
): Promise<OwnerResult<{ photo_id: string; job_id: string }>> {
	if (!isUuid(input.photo_id))
		return refuse("not_found", "There is no such photo.");
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.update(jobPhotos)
			.set({ removedAt: deps.clock.now(), caption: null })
			.where(and(eq(jobPhotos.id, input.photo_id), isNull(jobPhotos.removedAt)))
			.returning({ id: jobPhotos.id, jobId: jobPhotos.jobId });
		if (row === undefined)
			return refuse("not_found", "There is no such photo.");
		await auditOwner(tx, deps, "job_photo_removed", "job_photo", row.id, {});
		return done({ photo_id: row.id, job_id: row.jobId });
	});
}

/**
 * Deletes the files of every removed photo (a removal, an erased contact). A file that cannot
 * be deleted is counted and tried again by the next sweep.
 */
export async function sweepRemovedPhotos(
	deps: ServiceDeps,
	store: PhotoStore,
): Promise<{ deleted: number; failed: number }> {
	const rows = await deps.db
		.select({ id: jobPhotos.id, name: jobPhotos.fileName })
		.from(jobPhotos)
		.where(
			and(isNotNull(jobPhotos.removedAt), isNull(jobPhotos.fileDeletedAt)),
		);
	let deleted = 0;
	for (const row of rows) {
		try {
			await store.remove(row.name);
			await deps.db
				.update(jobPhotos)
				.set({ fileDeletedAt: deps.clock.now() })
				.where(eq(jobPhotos.id, row.id));
			deleted++;
		} catch {
			/* Counted below; the next sweep tries again. */
		}
	}
	return { deleted, failed: rows.length - deleted };
}
