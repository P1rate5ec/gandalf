import { asc, eq } from "drizzle-orm";
import type {
	PhotoExtension,
	PhotoStore,
} from "../../adapters/lead_photos/port.js";
import { leadPhotos, leads } from "../../db/schema.js";
import { cleanImage, type ImageType } from "../../domain/images/index.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import { removedPhotoFiles } from "../retention_photos.js";

/*
 * Photos a visitor sent with a request. Kept only after cleaning (domain/images), outside the
 * database and any web root, under random names. Shown to whoever is signed in to the inspection
 * UI and to nobody else.
 */

export const MAX_PHOTOS = 5;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const EXTENSION: Readonly<Record<ImageType, PhotoExtension>> = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
};

export interface KeptPhoto {
	readonly file_name: string;
	readonly media_type: ImageType;
	readonly bytes: number;
}

/** Cleans and stores what may be kept; the rest is only counted. A store that fails keeps none. */
export async function keepPhotos(
	store: PhotoStore,
	files: readonly Buffer[],
): Promise<{ kept: KeptPhoto[]; refused: number }> {
	const kept: KeptPhoto[] = [];
	for (const file of files) {
		if (kept.length >= MAX_PHOTOS || file.length > MAX_PHOTO_BYTES) continue;
		const cleaned = cleanImage(file);
		if (!cleaned.ok) continue;
		const { data, media_type } = cleaned.value;
		try {
			const file_name = await store.put(data, EXTENSION[media_type]);
			kept.push({ file_name, media_type, bytes: data.length });
		} catch {
			// The request itself matters more than its photos: it is stored without this one.
		}
	}
	return { kept, refused: files.length - kept.length };
}

export interface LeadPhoto {
	readonly id: string;
	readonly media_type: string;
	readonly bytes: number;
}

/** The photos of the leads of one call, oldest first. */
export async function listCallPhotos(
	deps: ServiceDeps,
	call_id: string,
): Promise<LeadPhoto[]> {
	const rows = await deps.db
		.select({ photo: leadPhotos })
		.from(leadPhotos)
		.innerJoin(leads, eq(leads.id, leadPhotos.leadId))
		.where(eq(leads.callId, call_id))
		.orderBy(asc(leadPhotos.createdAt), asc(leadPhotos.id));
	return rows.map(({ photo }) => ({
		id: photo.id,
		media_type: photo.mediaType,
		bytes: photo.bytes,
	}));
}

export async function readLeadPhoto(
	deps: ServiceDeps,
	store: PhotoStore,
	photo_id: string,
): Promise<{ media_type: string; data: Buffer } | null> {
	if (!isUuid(photo_id)) return null;
	const [row] = await deps.db
		.select()
		.from(leadPhotos)
		.where(eq(leadPhotos.id, photo_id));
	if (row === undefined) return null;
	const data = await store.get(row.fileName);
	return data === null ? null : { media_type: row.mediaType, data };
}

/**
 * Deletes the files of photos this database removed; returns how many. A file it knows nothing
 * about is another database's (or nobody's) and stays. Run by the retention commands.
 */
export async function sweepPhotos(
	deps: ServiceDeps,
	store: PhotoStore,
): Promise<number> {
	const gone = await removedPhotoFiles(deps.db);
	if (gone.size === 0) return 0;
	let removed = 0;
	for (const file of await store.list()) {
		if (!gone.has(file.name)) continue;
		await store.remove(file.name);
		removed++;
	}
	return removed;
}
