import { and, asc, count, eq, isNull } from "drizzle-orm";
import { stockItems, stockPhotos } from "../../db/schema.js";
import {
	MAX_PHOTO_BYTES,
	MAX_PHOTOS_PER_ITEM,
	sniffImage,
} from "../../domain/resale/images.js";
import type { StockProposal } from "../../domain/resale/proposal.js";
import { inTransaction, isUuid } from "../deps.js";
import {
	audit,
	cleanText,
	done,
	lockItem,
	NO_ITEM,
	no,
	type ResaleDeps,
	type ResaleResult,
	sha256,
} from "./common.js";

/*
 * Stock intake: the owner's photos and words become a proposal. Nothing here reaches the
 * catalogue; confirmItem (stock.ts) does, with facts the owner gave.
 */

const NO_STORE = no("photos_off", "There is no photo folder in this process.");

export async function proposeItem(
	deps: ResaleDeps,
	input: { owner_words: string | null },
): Promise<ResaleResult<{ item_id: string }>> {
	const words = cleanText(input.owner_words, 2000);
	if (words === null)
		return no("no_words", "Say in a few words what the item is.");
	const item_id = deps.ids.uuid();
	const now = deps.clock.now();
	await deps.db
		.insert(stockItems)
		.values({ id: item_id, ownerWords: words, createdAt: now, updatedAt: now });
	await audit(deps.db, deps, "stock_proposed", "stock_item", item_id);
	return done({ item_id });
}

export async function addPhoto(
	deps: ResaleDeps,
	input: { item_id: string; bytes: Uint8Array },
): Promise<ResaleResult<{ photo_id: string }>> {
	const store = deps.photos;
	if (store === undefined) return NO_STORE;
	if (input.bytes.length > MAX_PHOTO_BYTES)
		return no("photo_too_large", "The photo is larger than 8 MB.");
	const type = sniffImage(input.bytes);
	if (type === undefined)
		return no("not_a_photo", "The file is not a JPEG, PNG or WebP photo.");
	const digest = sha256(input.bytes);
	return inTransaction(deps, async (tx) => {
		const item = await lockItem(tx, input.item_id);
		if (item === undefined) return NO_ITEM;
		if (item.state === "written_off" && item.confirmedAt === null)
			return no("discarded", "This proposal was discarded.");
		const [same] = await tx
			.select({ id: stockPhotos.id })
			.from(stockPhotos)
			.where(
				and(eq(stockPhotos.itemId, item.id), eq(stockPhotos.sha256, digest)),
			);
		if (same !== undefined) return done({ photo_id: same.id });
		const [n] = await tx
			.select({ n: count() })
			.from(stockPhotos)
			.where(eq(stockPhotos.itemId, item.id));
		if ((n?.n ?? 0) >= MAX_PHOTOS_PER_ITEM)
			return no("too_many_photos", "An item has at most 10 photos.");
		const stored = await store.put(input.bytes, type);
		const photo_id = deps.ids.uuid();
		try {
			await tx.insert(stockPhotos).values({
				id: photo_id,
				itemId: item.id,
				storedName: stored,
				mediaType: type,
				byteLength: input.bytes.length,
				sha256: digest,
				addedAt: deps.clock.now(),
			});
		} catch (error) {
			await store.remove(stored);
			throw error;
		}
		await audit(tx, deps, "stock_photo_added", "stock_item", item.id, {
			photo_id,
			media_type: type,
			bytes: input.bytes.length,
		});
		return done({ photo_id });
	});
}

/** From the folder the owner drops files in; a photo that is kept leaves it. */
export async function addPhotoFromInbox(
	deps: ResaleDeps,
	input: { item_id: string; name: string },
): Promise<ResaleResult<{ photo_id: string }>> {
	if (deps.photos === undefined) return NO_STORE;
	const bytes = await deps.photos.readInbox(input.name);
	if (bytes === undefined)
		return no(
			"not_in_inbox",
			"There is no such photo file in the inbox folder.",
		);
	const added = await addPhoto(deps, { item_id: input.item_id, bytes });
	if (added.ok) await deps.photos.removeInbox(input.name);
	return added;
}

export function photosOf(deps: ResaleDeps, item_id: string) {
	return deps.db
		.select()
		.from(stockPhotos)
		.where(and(eq(stockPhotos.itemId, item_id), isNull(stockPhotos.removedAt)))
		.orderBy(asc(stockPhotos.addedAt), asc(stockPhotos.id));
}

/** One stored photo, by its row's id. */
export async function photoBytes(
	deps: ResaleDeps,
	photo_id: string,
): Promise<{ media_type: string; bytes: Uint8Array } | undefined> {
	if (!isUuid(photo_id) || deps.photos === undefined) return undefined;
	const [row] = await deps.db
		.select()
		.from(stockPhotos)
		.where(and(eq(stockPhotos.id, photo_id), isNull(stockPhotos.removedAt)));
	if (row === undefined) return undefined;
	const bytes = await deps.photos.read(row.storedName);
	return bytes === undefined ? undefined : { media_type: row.mediaType, bytes };
}

/**
 * Asks the describer for a proposal and keeps it on the item, beside the facts and never as
 * one. OFF unless this process was given a describer.
 */
export async function describeItem(
	deps: ResaleDeps,
	input: { item_id: string },
	signal: AbortSignal,
): Promise<ResaleResult<{ item_id: string; proposal: StockProposal }>> {
	const { describer, photos } = deps;
	if (describer === undefined || photos === undefined)
		return no(
			"describer_off",
			"Describing photos is off: set OWNER_STOCK_DESCRIBER.",
		);
	if (!isUuid(input.item_id)) return NO_ITEM;
	const [item] = await deps.db
		.select()
		.from(stockItems)
		.where(eq(stockItems.id, input.item_id));
	if (item === undefined) return NO_ITEM;
	const shown = [];
	for (const row of await photosOf(deps, item.id)) {
		const bytes = await photos.read(row.storedName);
		const media_type = bytes === undefined ? undefined : sniffImage(bytes);
		if (bytes !== undefined && media_type !== undefined)
			shown.push({ media_type, bytes });
	}
	if (shown.length === 0)
		return no("no_photo", "Add a photo of the item first.");
	const result = await describer.describe(
		{ photos: shown, owner_words: item.ownerWords ?? "" },
		signal,
	);
	if (!result.ok) {
		await audit(deps.db, deps, "stock_describe_failed", "stock_item", item.id, {
			code: result.code,
		});
		return no(`describer_${result.code}`, "The photos could not be described.");
	}
	await deps.db
		.update(stockItems)
		.set({
			proposal: result.proposal,
			proposalBy: describer.name,
			updatedAt: deps.clock.now(),
		})
		.where(eq(stockItems.id, item.id));
	await audit(deps.db, deps, "stock_described", "stock_item", item.id, {
		by: describer.name,
		photos: shown.length,
	});
	return done({ item_id: item.id, proposal: result.proposal });
}

/** A proposal the owner does not want: written off, and its photo files go. */
export async function discardProposal(
	deps: ResaleDeps,
	input: { item_id: string },
): Promise<ResaleResult<{ item_id: string }>> {
	const names: string[] = [];
	const result = await inTransaction(deps, async (tx) => {
		const item = await lockItem(tx, input.item_id);
		if (item === undefined) return NO_ITEM;
		if (item.state !== "proposed" || item.quantityOnHand > 0)
			return no(
				"not_a_proposal",
				"Only a proposal with nothing on hand can be discarded.",
			);
		await tx
			.update(stockItems)
			.set({ state: "written_off", updatedAt: deps.clock.now() })
			.where(eq(stockItems.id, item.id));
		const rows = await tx
			.update(stockPhotos)
			.set({ removedAt: deps.clock.now() })
			.where(
				and(eq(stockPhotos.itemId, item.id), isNull(stockPhotos.removedAt)),
			)
			.returning({ name: stockPhotos.storedName });
		names.push(...rows.map((row) => row.name));
		await audit(tx, deps, "stock_discarded", "stock_item", item.id);
		return done({ item_id: item.id });
	});
	if (result.ok) for (const name of names) await deps.photos?.remove(name);
	return result;
}
