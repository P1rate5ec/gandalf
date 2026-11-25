import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { listingDrafts, outboundMessages } from "../../../src/db/schema.js";
import { addPhoto, proposeItem } from "../../../src/services/resale/intake.js";
import {
	approveListing,
	draftListing,
	exportListing,
	itemListings,
	recordPublished,
	withdrawListing,
} from "../../../src/services/resale/listings.js";
import { changeStock } from "../../../src/services/resale/stock.js";
import { JPEG } from "../../support/photos.js";
import {
	createResaleWorld,
	must,
	type ResaleWorld,
	stocked,
} from "./support.js";

let w: ResaleWorld;
beforeEach(async () => {
	w = await createResaleWorld();
});
afterEach(() => w.close());

const auto = { channel: "marketplace", title: null, body: null };

test("a draft is made from confirmed facts, for a configured channel only", async () => {
	const { item_id } = await stocked(w);
	const draft = must(await draftListing(w.deps, { item_id, ...auto }));
	expect(draft).toMatchObject({
		title: "Oak chair",
		body: expect.stringContaining("Price: $120.00 CAD"),
	});
	expect(draft.body).not.toMatch(/Bay 2|Estate|43\.21/);
	expect(
		await draftListing(w.deps, { item_id, ...auto, channel: "nowhere" }),
	).toMatchObject({ error: { code: "unknown_channel" } });
	const { item_id: proposed } = must(
		await proposeItem(w.deps, { owner_words: "a lamp" }),
	);
	expect(
		await draftListing(w.deps, { item_id: proposed, ...auto }),
	).toMatchObject({ error: { code: "not_for_sale" } });
});

test("given words are checked by code against the record and the channel's lengths", async () => {
	const { item_id } = await stocked(w);
	expect(
		await draftListing(w.deps, {
			item_id,
			channel: "marketplace",
			title: "Vintage oak chair $99",
			body: "Solid",
		}),
	).toMatchObject({
		error: {
			code: "not_in_record",
			problems: expect.arrayContaining([
				"claim_not_in_record",
				"price_not_in_record",
			]),
		},
	});
	expect(
		await draftListing(w.deps, {
			item_id,
			channel: "classifieds",
			title: "Oak chair",
			body: "Oak chair ".repeat(40),
		}),
	).toMatchObject({
		error: {
			code: "not_in_record",
			problems: expect.arrayContaining(["body_too_long"]),
		},
	});
	must(
		await draftListing(w.deps, {
			item_id,
			channel: "classifieds",
			title: "Oak chair",
			body: "Oak chair, $120",
		}),
	);
	expect(await w.deps.db.select().from(listingDrafts)).toHaveLength(1);
});

test("draft, approved, published are the owner's steps in order; nothing is sent", async () => {
	const { item_id } = await stocked(w);
	const { listing_id } = must(await draftListing(w.deps, { item_id, ...auto }));
	expect(await recordPublished(w.deps, { listing_id })).toMatchObject({
		error: { code: "invalid_transition" },
	});
	expect(await exportListing(w.deps, { listing_id })).toMatchObject({
		error: { code: "not_approved" },
	});
	must(await approveListing(w.deps, { listing_id }));
	must(await recordPublished(w.deps, { listing_id }));
	expect(await approveListing(w.deps, { listing_id })).toMatchObject({
		error: { code: "invalid_transition" },
	});
	must(await withdrawListing(w.deps, { listing_id }));
	expect(await w.deps.db.select().from(outboundMessages)).toEqual([]);
});

test("a record that changed since is caught at approval, and shown as stale afterwards", async () => {
	const { item_id } = await stocked(w);
	const first = must(await draftListing(w.deps, { item_id, ...auto }));
	must(
		await changeStock(w.deps, {
			item_id,
			change: "facts",
			facts: { list_price_minor: 9900 },
		}),
	);
	expect(await approveListing(w.deps, first)).toMatchObject({
		error: { code: "not_in_record" },
	});
	const second = must(await draftListing(w.deps, { item_id, ...auto }));
	must(await approveListing(w.deps, second));
	must(
		await changeStock(w.deps, {
			item_id,
			change: "facts",
			facts: { list_price_minor: 8900 },
		}),
	);
	expect(
		(await itemListings(w.deps, item_id)).map((l) => [l.status, l.stale]),
	).toEqual([
		["approved", true],
		["withdrawn", true],
	]);
	expect(await exportListing(w.deps, second)).toMatchObject({
		error: { code: "not_in_record" },
	});
});

test("an approved listing is exported as text and photos", async () => {
	const { item_id } = await stocked(w);
	must(await addPhoto(w.deps, { item_id, bytes: JPEG }));
	const { listing_id, body } = must(
		await draftListing(w.deps, { item_id, ...auto }),
	);
	must(await approveListing(w.deps, { listing_id }));
	const { folder } = must(await exportListing(w.deps, { listing_id }));
	const path = join(w.dir, "exports", folder);
	expect(readdirSync(path).sort()).toEqual(["listing.txt", "photo-1.jpg"]);
	expect(readFileSync(join(path, "listing.txt"), "utf8")).toBe(
		`Oak chair\n\n${body}\n`,
	);
});
