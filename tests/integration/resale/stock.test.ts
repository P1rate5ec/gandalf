import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	auditEvents,
	products,
	stockItems,
	stockMovements,
} from "../../../src/db/schema.js";
import {
	findActiveProduct,
	getQuote,
	searchProducts,
} from "../../../src/services/catalog.js";
import { proposeItem } from "../../../src/services/resale/intake.js";
import {
	adoptProduct,
	changeStock,
	confirmItem,
	stockRecord,
} from "../../../src/services/resale/stock.js";
import {
	CHAIR,
	createResaleWorld,
	must,
	RESALE_CONFIG,
	type ResaleWorld,
	stocked,
} from "./support.js";

let w: ResaleWorld;
beforeEach(async () => {
	w = await createResaleWorld();
});
afterEach(() => w.close());

const movements = async (item_id: string) =>
	(
		await w.deps.db
			.select()
			.from(stockMovements)
			.where(eq(stockMovements.itemId, item_id))
	).map((m) => [m.kind, m.onHandDelta, m.heldDelta, m.returnedDelta]);

test("the owner's confirmation makes the product; cost, place and origin never reach the catalogue", async () => {
	const { item_id, sku } = await stocked(w);
	const found = await searchProducts(w.deps, "chair");
	expect(found).toEqual([
		{
			sku,
			name: "Oak chair",
			category: "furniture",
			availability: "in_stock",
			has_price: true,
		},
	]);
	const row = await findActiveProduct(w.deps, sku);
	expect(row).toMatchObject({
		quantityOnHand: 1,
		listPriceCents: 12000,
		currency: "CAD",
		source: "resale",
	});
	const quote = must(
		await getQuote(w.deps, { call_id: w.deps.ids.uuid(), sku, quantity: 1 }),
	);
	for (const seen of [found, row, quote])
		expect(JSON.stringify(seen)).not.toMatch(/4321|Bay 2|Estate/);
	expect(await movements(item_id)).toEqual([["opening", 1, 0, 0]]);
	expect(await stockRecord(w.deps, item_id)).toMatchObject({
		item: { state: "available", location: "Bay 2", unitCostMinor: 4321 },
		product: { sku },
	});
	expect(
		JSON.stringify(await w.deps.db.select().from(auditEvents)),
	).not.toMatch(/Bay 2|Estate/);
});

test("a confirmation needs a title, a count and one currency; it happens once; a sku is not taken twice", async () => {
	const { item_id } = must(
		await proposeItem(w.deps, { owner_words: "a chair" }),
	);
	for (const [over, code] of [
		[{ title: " " }, "no_title"],
		[{ quantity: 0 }, "bad_quantity"],
		[{ quantity: 1.5 }, "bad_quantity"],
		[{ list_price_minor: -1 }, "bad_amount"],
		[{ currency: "cad" }, "bad_currency"],
		[{ currency: "USD" }, "other_currency"],
		[{ title: "Chair $50 special" }, "money_in_text"],
	] as const)
		expect(
			await confirmItem(w.deps, { item_id, ...CHAIR, ...over }),
		).toMatchObject({ error: { code } });
	expect(await w.deps.db.select().from(products)).toEqual([]);
	must(await confirmItem(w.deps, { item_id, ...CHAIR, sku: "CH-1" }));
	expect(await confirmItem(w.deps, { item_id, ...CHAIR })).toMatchObject({
		error: { code: "already_confirmed" },
	});
	const next = must(await proposeItem(w.deps, { owner_words: "another" }));
	expect(
		await confirmItem(w.deps, { ...next, ...CHAIR, sku: "CH-1" }),
	).toMatchObject({ error: { code: "sku_taken" } });
});

test("a price, cost, place or origin the owner did not give stays unknown", async () => {
	const { item_id, sku } = await stocked(w, {
		list_price_minor: null as never,
		unit_cost_minor: null as never,
		location: null as never,
		provenance: null as never,
	});
	expect(await stockRecord(w.deps, item_id)).toMatchObject({
		item: { unitCostMinor: null, location: null, provenance: null },
	});
	expect(
		await getQuote(w.deps, {
			call_id: w.deps.ids.uuid(),
			sku,
			quantity: 1,
		}).catch(() => null),
	).not.toMatchObject({ ok: true });
});

test("without a configured or given currency an amount is refused", async () => {
	await w.close();
	w = await createResaleWorld({
		...RESALE_CONFIG,
		locale: undefined,
		scheduling: undefined,
	});
	const { item_id } = must(
		await proposeItem(w.deps, { owner_words: "a chair" }),
	);
	expect(
		await confirmItem(w.deps, { item_id, ...CHAIR, currency: null }),
	).toMatchObject({ error: { code: "currency_unknown" } });
	must(
		await confirmItem(w.deps, {
			item_id,
			...CHAIR,
			currency: null,
			list_price_minor: null,
			unit_cost_minor: null,
		}),
	);
});

test("only stock that can be sold is in the catalogue; a write-off or a count correction moves it, append-only", async () => {
	const { item_id, sku } = await stocked(w, { quantity: 3 });
	must(
		await changeStock(w.deps, { item_id, change: "write_off", quantity: 2 }),
	);
	expect(await findActiveProduct(w.deps, sku)).toMatchObject({
		quantityOnHand: 1,
	});
	must(
		await changeStock(w.deps, { item_id, change: "write_off", quantity: 1 }),
	);
	expect(await findActiveProduct(w.deps, sku)).toBeUndefined();
	expect(await searchProducts(w.deps, "chair")).toEqual([]);
	expect((await stockRecord(w.deps, item_id))?.item.state).toBe("written_off");
	expect(
		await changeStock(w.deps, { item_id, change: "write_off", quantity: 1 }),
	).toMatchObject({ error: { code: "not_enough" } });
	must(await changeStock(w.deps, { item_id, change: "count", quantity: 4 }));
	expect(await findActiveProduct(w.deps, sku)).toMatchObject({
		quantityOnHand: 4,
	});
	expect(
		await changeStock(w.deps, { item_id, change: "restock", quantity: 1 }),
	).toMatchObject({ error: { code: "not_enough" } });
	expect(await movements(item_id)).toEqual([
		["opening", 3, 0, 0],
		["write_off", -2, 0, 0],
		["write_off", -1, 0, 0],
		["count_correction", 4, 0, 0],
	]);
	const [first] = await w.deps.db.select().from(stockMovements);
	await expect(
		w.deps.db
			.update(stockMovements)
			.set({ onHandDelta: 9 })
			.where(eq(stockMovements.id, first?.id ?? "")),
	).rejects.toThrow();
	await expect(w.deps.db.delete(stockMovements)).rejects.toThrow();
});

test("facts can be corrected: the location and price move, the history does not", async () => {
	const { item_id, sku } = await stocked(w);
	must(
		await changeStock(w.deps, {
			item_id,
			change: "facts",
			facts: {
				location: "Bay 9",
				list_price_minor: 9900,
				condition: "Repaired",
			},
		}),
	);
	expect(await findActiveProduct(w.deps, sku)).toMatchObject({
		listPriceCents: 9900,
	});
	expect((await stockRecord(w.deps, item_id))?.item).toMatchObject({
		location: "Bay 9",
		condition: "Repaired",
		title: "Oak chair",
	});
	expect(await movements(item_id)).toHaveLength(1);
});

test("a product already in the catalogue can be taken into stock once, with the owner's count", async () => {
	const [p] = await w.deps.db
		.insert(products)
		.values({
			sku: "OLD-1",
			name: "Old lamp",
			listPriceCents: 500,
			currency: "CAD",
			quantityOnHand: null,
		})
		.returning();
	const { item_id } = must(
		await adoptProduct(w.deps, {
			sku: "OLD-1",
			quantity: 2,
			location: null,
			unit_cost_minor: 100,
		}),
	);
	expect(await stockRecord(w.deps, item_id)).toMatchObject({
		item: { title: "Old lamp", state: "available", quantityOnHand: 2 },
		product: { id: p?.id },
	});
	expect(await findActiveProduct(w.deps, "OLD-1")).toMatchObject({
		quantityOnHand: 2,
		listPriceCents: 500,
	});
	expect(
		await adoptProduct(w.deps, {
			sku: "OLD-1",
			quantity: 2,
			location: null,
			unit_cost_minor: null,
		}),
	).toMatchObject({ error: { code: "already_in_stock" } });
	expect(
		await adoptProduct(w.deps, {
			sku: "NOPE",
			quantity: 2,
			location: null,
			unit_cost_minor: null,
		}),
	).toMatchObject({ error: { code: "unknown_product" } });
	expect(await w.deps.db.select().from(stockItems)).toHaveLength(1);
});
