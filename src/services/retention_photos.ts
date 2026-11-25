import { inArray } from "drizzle-orm";
import { leadPhotos } from "../db/schema.js";
import type { DbOrTx } from "./deps.js";

/**
 * The photos of leads that were erased or expired: their rows go in the same transaction, and
 * with the row the only name of the file. The files go at the next sweep (website/photos.ts),
 * which the two retention commands run themselves.
 */
export async function removePhotosOfLeads(
	db: DbOrTx,
	lead_ids: readonly string[],
): Promise<void> {
	if (lead_ids.length === 0) return;
	await db.delete(leadPhotos).where(inArray(leadPhotos.leadId, [...lead_ids]));
}
