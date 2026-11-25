import { eq, inArray, sql } from "drizzle-orm";
import { auditEvents, leadPhotos } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import type { DbOrTx } from "./deps.js";

const REMOVED = "lead_photo_removed";

/**
 * The photos of leads that were erased or expired: their rows go in the same transaction, which
 * writes down the file names (random; they say nothing about anybody). The files go at the next
 * sweep (website/photos.ts), which the two retention commands run themselves and which deletes
 * those files and no other.
 */
export async function removePhotosOfLeads(
	db: DbOrTx,
	lead_ids: readonly string[],
	at: Date,
): Promise<string[]> {
	if (lead_ids.length === 0) return [];
	const rows = await db
		.delete(leadPhotos)
		.where(inArray(leadPhotos.leadId, [...lead_ids]))
		.returning({ id: leadPhotos.id, file: leadPhotos.fileName });
	for (const row of rows)
		await recordAudit(db, {
			actor_type: "system",
			action: REMOVED,
			entity_type: "lead_photo",
			entity_id: row.id,
			data: { file: row.file },
			at,
		});
	return rows.map((row) => row.file);
}

/** Every file name this database once held and has removed. */
export async function removedPhotoFiles(db: DbOrTx): Promise<Set<string>> {
	const rows = await db
		.select({ file: sql<string | null>`${auditEvents.data} ->> 'file'` })
		.from(auditEvents)
		.where(eq(auditEvents.action, REMOVED));
	return new Set(rows.flatMap((row) => (row.file === null ? [] : [row.file])));
}
