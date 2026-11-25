import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	contacts,
	outboundMessages,
	productRequests,
	products,
	stockItems,
	stockMovements,
	stockSales,
} from "../../../src/db/schema.js";
import {
	proposeAgreement,
	recordInquiry,
} from "../../../src/services/resale/conversations.js";
import { decideRequest } from "../../../src/services/resale/requests.js";
import {
	recordReturn,
	recordSale,
	type SaleInput,
} from "../../../src/services/resale/sales.js";
import { changeStock } from "../../../src/services/resale/stock.js";
import {
	createResaleWorld,
	must,
	RESALE_CONFIG,
	type ResaleWorld,
	stocked,
} from "./support.js";

let w: ResaleWorld;
let sku: string;
let item_id: string;
let product_id: string;
beforeEach(async () => {
	w = await createResaleWorld();
	({ sku, item_id, product_id } = await stocked(w, { quantity: 3 }));
});
afterEach(() => w.close());

const sell = (over: Partial<SaleInput> = {}) =>
	recordSale(w.deps, {
		item_id,
		product_request_id: null,
		contact_id: null,
		quantity: 1,
		unit_price_minor: 10000,
		currency: null,
		payment_method: "cash",
		sold_at: null,
		receipt: true,
		...over,
	});
const counts = async () => {
	const [i] = await w.deps.db.select().from(stockItems);
	const [p] = await w.deps.db
		.select()
		.from(products)
		.where(eq(products.id, product_id));
	return [
		i?.quantityOnHand,
		i?.quantityHeld,
		i?.quantityReturned,
		i?.quantitySold,
		p?.quantityOnHand,
	];
};
async function pat(): Promise<string> {
	const [row] = await w.deps.db
		.insert(contacts)
		.values({ fullName: "Pat", email: "pat@example.test" })
		.returning();
	return row?.id ?? "";
}
async function held(contact_id: string, quantity: number): Promise<string> {
	const { conversation_id } = must(
		await recordInquiry(w.deps, {
			conversation_id: null,
			sku,
			channel: "pasted",
			from: null,
			contact_id,
			text: "hi",
			offer: null,
		}),
	);
	const { product_request_id } = must(
		await proposeAgreement(w.deps, {
			conversation_id,
			quantity,
			unit_price_minor: 10000,
			currency: null,
		}),
	);
	must(
		await decideRequest(w.deps, {
			product_request_id,
			approve: true,
			hold_until: new Date(w.deps.clock.now().getTime() + 86_400_000),
		}),
	);
	return product_request_id;
}

describe("a sale", () => {
	test("takes the units, works the tax out, keeps the cost for the owner and no buyer's card", async () => {
		const out = must(await sell({ quantity: 2 }));
		expect(out.money).toMatchObject({
			subtotal_minor: 20000,
			tax_minor: 2600,
			total_minor: 22600,
		});
		expect(out).toMatchObject({
			currency: "CAD",
			receipt_message_id: null,
			product_request_id: null,
		});
		expect(out.receipt_text).toContain("Total: $226.00 CAD");
		expect(out.receipt_text).not.toMatch(/43\.21|86\.42|margin|cost/i);
		expect(await counts()).toEqual([1, 0, 0, 2, 1]);
		expect(await w.deps.db.select().from(stockSales)).toMatchObject([
			{
				costMinor: 8642,
				netMinor: 20000,
				paymentMethod: "cash",
				recordedBy: "owner",
			},
		]);
		expect(
			(await w.deps.db.select().from(stockMovements)).map((m) => m.kind).sort(),
		).toEqual(["opening", "sale"]);
	});

	test("with tax unknown has no total, and says so on the receipt", async () => {
		await w.close();
		w = await createResaleWorld({ ...RESALE_CONFIG, pricing: {} });
		({ sku, item_id, product_id } = await stocked(w));
		const out = must(await sell());
		expect(out.money.total_minor).toBeNull();
		expect(out.receipt_text).not.toContain("Total");
		expect(out.receipt_text).toContain("Tax: not stated");
	});

	test("to a known buyer fulfils the request it answers and drafts the receipt, unsent", async () => {
		const contact_id = await pat();
		const request = await held(contact_id, 2);
		expect(await counts()).toEqual([3, 2, 0, 0, 1]);
		const out = must(await sell({ contact_id, quantity: 1 }));
		expect(out.product_request_id).toBe(request);
		expect(await counts()).toEqual([2, 0, 0, 1, 2]);
		expect((await w.deps.db.select().from(productRequests))[0]?.status).toBe(
			"fulfilled",
		);
		const messages = await w.deps.db.select().from(outboundMessages);
		expect(messages).toMatchObject([
			{
				id: out.receipt_message_id,
				template: "resale_receipt",
				status: "pending_approval",
				toAddress: "pat@example.test",
			},
		]);
	});

	test("to a known buyer without a request leaves a fulfilled one, so follow-ups know", async () => {
		const contact_id = await pat();
		const out = must(await sell({ contact_id, receipt: false }));
		expect(out.receipt_message_id).toBeNull();
		expect(await w.deps.db.select().from(productRequests)).toMatchObject([
			{
				id: out.product_request_id,
				contactId: contact_id,
				status: "fulfilled",
				kind: "order_inquiry",
			},
		]);
	});

	test("cannot take another buyer's held units, more than there are, or a future date", async () => {
		const contact_id = await pat();
		const request = await held(contact_id, 2);
		expect(await sell({ quantity: 2 })).toMatchObject({
			error: { code: "not_enough" },
		});
		expect(await sell({ quantity: 4, contact_id })).toMatchObject({
			error: { code: "not_enough" },
		});
		expect(await counts()).toEqual([3, 2, 0, 0, 1]);
		expect(
			await sell({ sold_at: new Date(w.deps.clock.now().getTime() + 1000) }),
		).toMatchObject({ error: { code: "in_the_future" } });
		expect(await sell({ quantity: 0 })).toMatchObject({
			error: { code: "bad_quantity" },
		});
		expect(await sell({ unit_price_minor: -1 })).toMatchObject({
			error: { code: "bad_amount" },
		});
		expect(await sell({ item_id: "x" })).toMatchObject({
			error: { code: "not_found" },
		});
		const other = await pat2();
		expect(
			await sell({ product_request_id: request, contact_id: other }),
		).toMatchObject({ error: { code: "other_contact" } });
		const held2 = await held(contact_id, 1);
		expect(await sell({ contact_id })).toMatchObject({
			error: { code: "which_request" },
		});
		must(await sell({ contact_id, product_request_id: held2 }));
		expect(await sell({ contact_id, product_request_id: held2 })).toMatchObject(
			{ error: { code: "invalid_transition" } },
		);
	});
});
async function pat2(): Promise<string> {
	const [row] = await w.deps.db
		.insert(contacts)
		.values({ fullName: "Sam" })
		.returning();
	return row?.id ?? "";
}

describe("a return", () => {
	/* Review L6. */
	test("with tax unknown gives back no more than the price without tax", async () => {
		await w.close();
		w = await createResaleWorld({ ...RESALE_CONFIG, pricing: {} });
		({ sku, item_id, product_id } = await stocked(w));
		const { sale_id } = must(await sell());
		const back = (refund_minor: number) =>
			recordReturn(w.deps, {
				sale_id,
				quantity: 1,
				refund_minor,
				currency: null,
				reason: "faulty",
			});
		expect(await back(10001)).toMatchObject({ error: { code: "bad_amount" } });
		must(await back(10000));
	});

	test("puts the units aside; never more than sold or paid; the owner sells or writes them off", async () => {
		const { sale_id } = must(await sell({ quantity: 2 }));
		const back = (over = {}) =>
			recordReturn(w.deps, {
				sale_id,
				quantity: 1,
				refund_minor: 11300,
				currency: null,
				reason: "faulty",
				...over,
			});
		must(await back());
		expect(await counts()).toEqual([1, 0, 1, 1, 1]);
		expect(await back({ quantity: 2 })).toMatchObject({
			error: { code: "bad_quantity" },
		});
		expect(await back({ refund_minor: 11301 })).toMatchObject({
			error: { code: "bad_amount" },
		});
		must(await back());
		expect(await back()).toMatchObject({ error: { code: "bad_quantity" } });
		must(
			await changeStock(w.deps, { item_id, change: "restock", quantity: 1 }),
		);
		expect(await counts()).toEqual([2, 0, 1, 0, 2]);
		must(
			await changeStock(w.deps, { item_id, change: "write_off", quantity: 3 }),
		);
		expect(await counts()).toEqual([0, 0, 0, 0, 0]);
		expect(
			await recordReturn(w.deps, {
				sale_id: "x",
				quantity: 1,
				refund_minor: 0,
				currency: null,
				reason: "other",
			}),
		).toMatchObject({ error: { code: "not_found" } });
	});
});

test("the audit holds ids and counts; sales and returns cannot be changed or removed", async () => {
	const { sale_id } = must(await sell());
	expect(
		JSON.stringify(await w.deps.db.select().from(auditEvents)),
	).not.toMatch(/10000|11300|4321/);
	await expect(
		w.deps.db
			.update(stockSales)
			.set({ quantity: 9 })
			.where(eq(stockSales.id, sale_id)),
	).rejects.toThrow();
	await expect(w.deps.db.delete(stockSales)).rejects.toThrow();
});
