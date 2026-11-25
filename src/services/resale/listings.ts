import { and, desc, eq, inArray } from "drizzle-orm";
import { listingDrafts, products, stockItems } from "../../db/schema.js";
import {
	checkListingText,
	composeListing,
	type ListingFacts,
	type ListingProblem,
	type ListingText,
} from "../../domain/resale/listing.js";
import { inTransaction, isUuid, type Tx } from "../deps.js";
import {
	audit,
	cleanText,
	done,
	no,
	type ResaleDeps,
	type ResaleError,
	type ResaleResult,
	type StockItem,
	sha256,
} from "./common.js";
import { photosOf } from "./intake.js";

/*
 * Listing drafts. The text is from the record, or is checked against it, when it is drafted,
 * when the owner approves it and when it is exported. "Published" is a note of what the owner
 * says he did: nothing in this system posts anything.
 */

type Draft = typeof listingDrafts.$inferSelect;
export type ListingRefusal = {
	ok: false;
	error: ResaleError & { readonly problems?: readonly ListingProblem[] };
};

const NO_LISTING = no("not_found", "There is no such listing draft.");
const NOT_FOR_SALE = no(
	"not_for_sale",
	"Only a confirmed item that is for sale can be listed.",
);

const notInRecord = (problems: readonly ListingProblem[]): ListingRefusal => ({
	ok: false,
	error: {
		code: "not_in_record",
		message: "The text says something the record does not, or is too long.",
		problems,
	},
});

function factsOf(
	item: StockItem,
	product: typeof products.$inferSelect,
): ListingFacts {
	return {
		title: item.title ?? product.name,
		category: item.category,
		condition: item.condition,
		measurements: item.measurements,
		price_minor: product.listPriceCents,
		currency: product.currency,
		quantity: item.quantityOnHand - item.quantityHeld,
	};
}

/** Without the count: one sold does not make a listing wrong about the thing. */
const factsHash = (f: ListingFacts): string =>
	sha256(
		JSON.stringify([
			f.title,
			f.category,
			f.condition,
			f.measurements,
			f.price_minor,
			f.currency,
		]),
	);

async function loadFacts(
	db: Tx | ResaleDeps["db"],
	item_id: string,
): Promise<ListingFacts | undefined> {
	if (!isUuid(item_id)) return undefined;
	const [row] = await db
		.select({ item: stockItems, product: products })
		.from(stockItems)
		.innerJoin(products, eq(products.id, stockItems.productId))
		.where(eq(stockItems.id, item_id));
	return row === undefined ? undefined : factsOf(row.item, row.product);
}

export function listingChannels(deps: ResaleDeps): string[] {
	return Object.keys(deps.config.resale.listing_channels);
}

const rulesFor = (deps: ResaleDeps, channel: string) =>
	Object.hasOwn(deps.config.resale.listing_channels, channel)
		? deps.config.resale.listing_channels[channel]
		: undefined;

/** Null title and body: composed by code from the record. */
export async function draftListing(
	deps: ResaleDeps,
	input: {
		item_id: string;
		channel: string;
		title: string | null;
		body: string | null;
	},
): Promise<
	{ ok: true; value: { listing_id: string } & ListingText } | ListingRefusal
> {
	const rules = rulesFor(deps, input.channel);
	if (rules === undefined)
		return no(
			"unknown_channel",
			"That listing channel is not configured (resale.listing_channels).",
		);
	return inTransaction(deps, async (tx) => {
		const facts = await loadFacts(tx, input.item_id);
		if (facts === undefined || facts.quantity < 1) return NOT_FOR_SALE;
		const composed = composeListing(facts);
		const text: ListingText = {
			title: cleanText(input.title, 500) ?? composed.title,
			body: cleanText(input.body, 20_000) ?? composed.body,
		};
		const problems = checkListingText(text, facts, rules);
		if (problems.length > 0) return notInRecord(problems);
		const now = deps.clock.now();
		await tx
			.update(listingDrafts)
			.set({ status: "withdrawn", withdrawnAt: now, updatedAt: now })
			.where(
				and(
					eq(listingDrafts.itemId, input.item_id),
					eq(listingDrafts.channel, input.channel),
					eq(listingDrafts.status, "draft"),
				),
			);
		const listing_id = deps.ids.uuid();
		await tx.insert(listingDrafts).values({
			id: listing_id,
			itemId: input.item_id,
			channel: input.channel,
			...text,
			factsSha256: factsHash(facts),
			createdAt: now,
			updatedAt: now,
		});
		await audit(tx, deps, "listing_drafted", "listing_draft", listing_id, {
			channel: input.channel,
		});
		return done({ listing_id, ...text });
	});
}

async function lockListing(
	tx: Tx,
	listing_id: string,
): Promise<Draft | undefined> {
	if (!isUuid(listing_id)) return undefined;
	const [row] = await tx
		.select()
		.from(listingDrafts)
		.where(eq(listingDrafts.id, listing_id))
		.for("update");
	return row;
}

/** The record must still hold everything the text says. */
async function problemsNow(
	deps: ResaleDeps,
	db: Tx | ResaleDeps["db"],
	draft: Draft,
): Promise<ListingRefusal | undefined> {
	const rules = rulesFor(deps, draft.channel);
	if (rules === undefined)
		return no("unknown_channel", "That listing channel is not configured.");
	const facts = await loadFacts(db, draft.itemId);
	if (facts === undefined || facts.quantity < 1) return NOT_FOR_SALE;
	const problems = checkListingText(draft, facts, rules);
	return problems.length > 0 ? notInRecord(problems) : undefined;
}

type Step = "approved" | "published" | "withdrawn";
const FROM: Readonly<Record<Step, readonly Draft["status"][]>> = {
	approved: ["draft"],
	published: ["approved"],
	withdrawn: ["draft", "approved", "published"],
};

function step(
	deps: ResaleDeps,
	listing_id: string,
	to: Step,
): Promise<ResaleResult<{ listing_id: string }> | ListingRefusal> {
	return inTransaction(deps, async (tx) => {
		const draft = await lockListing(tx, listing_id);
		if (draft === undefined) return NO_LISTING;
		if (!FROM[to].includes(draft.status))
			return no(
				"invalid_transition",
				`A listing that is ${draft.status} cannot become ${to}.`,
			);
		if (to === "approved") {
			const problem = await problemsNow(deps, tx, draft);
			if (problem !== undefined) return problem;
		}
		const now = deps.clock.now();
		await tx
			.update(listingDrafts)
			.set({
				status: to,
				updatedAt: now,
				...(to === "approved" ? { approvedAt: now } : {}),
				...(to === "published" ? { publishedAt: now } : {}),
				...(to === "withdrawn" ? { withdrawnAt: now } : {}),
			})
			.where(eq(listingDrafts.id, listing_id));
		await audit(tx, deps, `listing_${to}`, "listing_draft", listing_id, {
			channel: draft.channel,
		});
		return done({ listing_id });
	});
}

export const approveListing = (deps: ResaleDeps, i: { listing_id: string }) =>
	step(deps, i.listing_id, "approved");
export const recordPublished = (deps: ResaleDeps, i: { listing_id: string }) =>
	step(deps, i.listing_id, "published");
export const withdrawListing = (deps: ResaleDeps, i: { listing_id: string }) =>
	step(deps, i.listing_id, "withdrawn");

export async function exportListing(
	deps: ResaleDeps,
	input: { listing_id: string },
): Promise<ResaleResult<{ folder: string; photos: number }> | ListingRefusal> {
	const store = deps.photos;
	if (store === undefined)
		return no("photos_off", "There is no photo folder in this process.");
	if (!isUuid(input.listing_id)) return NO_LISTING;
	const [draft] = await deps.db
		.select()
		.from(listingDrafts)
		.where(eq(listingDrafts.id, input.listing_id));
	if (draft === undefined) return NO_LISTING;
	if (!["approved", "published"].includes(draft.status))
		return no("not_approved", "Approve the listing first.");
	const problem = await problemsNow(deps, deps.db, draft);
	if (problem !== undefined) return problem;
	const photos = await photosOf(deps, draft.itemId);
	const folder = await store.exportListing(
		`${draft.title}\n\n${draft.body}`,
		photos.map((photo) => photo.storedName),
	);
	await audit(deps.db, deps, "listing_exported", "listing_draft", draft.id, {
		photos: photos.length,
	});
	return done({ folder, photos: photos.length });
}

/** An item's listings, newest first; stale when the record has changed since the draft. */
export async function itemListings(deps: ResaleDeps, item_id: string) {
	const facts = await loadFacts(deps.db, item_id);
	if (facts === undefined) return [];
	const hash = factsHash(facts);
	const rows = await deps.db
		.select()
		.from(listingDrafts)
		.where(eq(listingDrafts.itemId, item_id))
		.orderBy(desc(listingDrafts.createdAt), desc(listingDrafts.id));
	return rows.map((row) => ({ ...row, stale: row.factsSha256 !== hash }));
}

/** Live listings whose thing is no longer for sale, or has changed: for the owner to take down. */
export async function staleListings(deps: ResaleDeps) {
	const rows = await deps.db
		.select({ listing: listingDrafts, item: stockItems, product: products })
		.from(listingDrafts)
		.innerJoin(stockItems, eq(stockItems.id, listingDrafts.itemId))
		.innerJoin(products, eq(products.id, stockItems.productId))
		.where(inArray(listingDrafts.status, ["approved", "published"]));
	return rows.flatMap(({ listing, item, product }) => {
		const facts = factsOf(item, product);
		const gone = facts.quantity < 1;
		return gone || listing.factsSha256 !== factsHash(facts)
			? [{ listing, title: facts.title, gone }]
			: [];
	});
}
