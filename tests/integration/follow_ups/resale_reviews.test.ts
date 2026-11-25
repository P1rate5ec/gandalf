import { eq } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { products } from "../../../src/db/schema.js";
import { recordProductQuoteSent } from "../../../src/services/follow_ups/owner_jobs.js";
import {
	recordReturn,
	recordSale,
} from "../../../src/services/resale/sales.js";
import { adoptProduct } from "../../../src/services/resale/stock.js";
import { addRequest } from "./records.js";
import {
	approved,
	contactWith,
	createWorld,
	DAY,
	HOUR,
	must,
	on,
	sentFor,
	type World,
} from "./support.js";

/* The review trigger and function 27, as a recorded resale sale moves them. */

let w: World;
afterEach(async () => {
	await w?.close();
});

async function stock(): Promise<string> {
	const id = w.deps.ids.uuid();
	await w.deps.db.insert(products).values({
		id,
		sku: `CH-${id.slice(-4)}`,
		name: "Oak chair",
		currency: "CAD",
		listPriceCents: 10_000,
	});
	return (
		await must(
			adoptProduct(w.deps, {
				sku: `CH-${id.slice(-4)}`,
				quantity: 9,
				location: null,
				unit_cost_minor: null,
			}),
		)
	).item_id;
}
const sell = (item_id: string, contact_id: string | null) =>
	must(
		recordSale(w.deps, {
			item_id,
			product_request_id: null,
			contact_id,
			quantity: 1,
			unit_price_minor: 9000,
			currency: null,
			payment_method: "cash",
			sold_at: null,
			receipt: false,
		}),
	);

test("one review request per sale to a known buyer; none after a return or without a buyer", async () => {
	w = await createWorld({
		review_wait_minutes: 60,
		review_link: "https://reviews.example/leave",
	});
	await approved(w, "review_after_completion");
	const item = await stock();
	const buyer = await contactWith(w);
	const back = await contactWith(w);
	await sell(item, buyer.id);
	await sell(item, null);
	const { sale_id } = await sell(item, back.id);
	await must(
		recordReturn(w.deps, {
			sale_id,
			quantity: 1,
			refund_minor: 0,
			currency: null,
			reason: "faulty",
		}),
	);
	await on(w, 3);
	w.advance(2 * HOUR);
	await w.run();
	await w.run();
	const sent = await sentFor(w, "review_after_completion");
	expect(sent.map((m) => m.contactId)).toEqual([buyer.id]);
});

test("27 stops for a quote whose sale was recorded", async () => {
	w = await createWorld();
	await approved(w, "product_quote_day_2_5_10");
	const contact = await contactWith(w);
	const id = await addRequest(w, contact.id, "quote");
	const [row] = await w.deps.db
		.select({ sku: products.sku, id: products.id })
		.from(products);
	await w.deps.db
		.update(products)
		.set({ currency: "CAD" })
		.where(eq(products.id, row?.id ?? ""));
	const { item_id } = await must(
		adoptProduct(w.deps, {
			sku: row?.sku ?? "",
			quantity: 2,
			location: null,
			unit_cost_minor: null,
		}),
	);
	await must(
		recordProductQuoteSent(w.deps, {
			product_request_id: id,
			channel: "email",
		}),
	);
	const sale = await sell(item_id, contact.id);
	expect(sale.product_request_id).toBe(id);
	await on(w, 27);
	w.advance(2 * DAY);
	await w.run();
	expect(await sentFor(w, "product_quote_day_2_5_10")).toEqual([]);
});
