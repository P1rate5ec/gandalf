import { afterEach, beforeEach, expect, test } from "vitest";
import {
	buyLeads,
	outboundMessages,
	resaleConversations,
	resaleMessages,
	stockItems,
	stockPurchases,
} from "../../../src/db/schema.js";
import {
	addBuyLead,
	recordPurchase,
} from "../../../src/services/resale/buying.js";
import { recordInquiry } from "../../../src/services/resale/conversations.js";
import { recordSale } from "../../../src/services/resale/sales.js";
import { confirmItem } from "../../../src/services/resale/stock.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import {
	CHAIR,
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

test("past the configured age the words, the address and the origin go; amounts and counts stay", async () => {
	const { sku } = await stocked(w);
	must(
		await recordInquiry(w.deps, {
			conversation_id: null,
			sku,
			channel: "email",
			from: "pat@example.test",
			contact_id: null,
			text: "private words",
			offer: null,
		}),
	);
	const { buy_lead_id } = must(
		await addBuyLead(w.deps, {
			description: "private lead words",
			category: null,
			quantity: 1,
			asking_unit_minor: null,
			currency: null,
			contact_id: null,
		}),
	);
	const { item_id } = must(
		await recordPurchase(w.deps, {
			buy_lead_id,
			owner_words: null,
			quantity: 1,
			unit_cost_minor: 500,
			currency: null,
			provenance: "private origin",
		}),
	);
	must(
		await confirmItem(w.deps, {
			item_id,
			...CHAIR,
			quantity: null,
			unit_cost_minor: null,
			provenance: null,
		}),
	);
	must(
		await recordSale(w.deps, {
			item_id,
			product_request_id: null,
			contact_id: null,
			quantity: 1,
			unit_price_minor: 900,
			currency: null,
			payment_method: "cash",
			sold_at: null,
			receipt: false,
		}),
	);
	must(
		await addBuyLead(w.deps, {
			description: "open lead",
			category: null,
			quantity: null,
			asking_unit_minor: null,
			currency: null,
			contact_id: null,
		}),
	);
	w.deps.clock.advance(4000 * 86_400_000);
	await purge();
	const left = JSON.stringify([
		await w.deps.db.select().from(resaleConversations),
		await w.deps.db.select().from(resaleMessages),
		await w.deps.db.select().from(outboundMessages),
		await w.deps.db.select().from(buyLeads),
		await w.deps.db.select().from(stockItems),
	]);
	expect(left).not.toMatch(/private|pat@example/);
	expect(left).toContain("open lead");
	expect(await w.deps.db.select().from(stockPurchases)).toMatchObject([
		{ unitCostMinor: 500 },
	]);
	await purge();
});

const purge = () => purgeExpiredPersonalData(w.deps, w.deps.clock.now());
