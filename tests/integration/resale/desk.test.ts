import { afterEach, beforeEach, expect, test } from "vitest";
import {
	proposeAgreement,
	recordInquiry,
} from "../../../src/services/resale/conversations.js";
import { resaleDesk } from "../../../src/services/resale/desk.js";
import { proposeItem } from "../../../src/services/resale/intake.js";
import { decideRequest } from "../../../src/services/resale/requests.js";
import {
	recordReturn,
	recordSale,
} from "../../../src/services/resale/sales.js";
import {
	createResaleWorld,
	must,
	RESALE_CONFIG,
	type ResaleWorld,
	stocked,
} from "./support.js";

let w: ResaleWorld;
beforeEach(async () => {
	w = await createResaleWorld({
		...RESALE_CONFIG,
		resale: { ...RESALE_CONFIG.resale, aged_days: 30 },
	});
});
afterEach(() => w.close());
const DAY = 86_400_000;

test("aged stock, holds lapsing, requests and offers waiting, margin by month in the business's own days", async () => {
	const { item_id, sku } = await stocked(w, { quantity: 5 });
	must(await proposeItem(w.deps, { owner_words: "a lamp" }));
	const say = (text: string, amount: number | null) =>
		recordInquiry(w.deps, {
			conversation_id: null,
			sku,
			channel: "email",
			from: "b@example.test",
			contact_id: null,
			text,
			offer:
				amount === null
					? null
					: {
							amount_minor: amount,
							for: "each",
							quantity: 1,
							claimed_conditions: [],
							bundle_skus: [],
						},
		});
	const { conversation_id } = must(await say("$50?", 5000));
	const agree = async () =>
		must(
			await proposeAgreement(w.deps, {
				conversation_id,
				quantity: 1,
				unit_price_minor: 11000,
				currency: null,
			}),
		).product_request_id;
	const one = await agree();
	const two = await agree();
	must(
		await decideRequest(w.deps, {
			product_request_id: one,
			approve: true,
			hold_until: new Date(w.deps.clock.now().getTime() + 2 * DAY),
		}),
	);
	const first = await resaleDesk(w.deps);
	expect(first).toMatchObject({
		currency: "CAD",
		items: { available: 1, proposed: 1 },
		aged: [],
		holds: [{ product_request_id: one, ended: false, quantity: 1 }],
		requests_waiting: [{ product_request_id: two, unit_price_minor: 11000 }],
		offers_waiting: [{ conversation_id, decision: "disabled" }],
		months: [],
		stale_listings: 0,
	});
	const sale = {
		item_id,
		product_request_id: null,
		contact_id: null,
		quantity: 1,
		unit_price_minor: 10000,
		currency: null,
		payment_method: "cash" as const,
		receipt: false,
	};
	/* 23:30 on 31 December in Toronto is already January in UTC. */
	const { sale_id } = must(
		await recordSale(w.deps, {
			...sale,
			sold_at: new Date("2030-01-01T04:30:00Z"),
		}),
	);
	must(await recordSale(w.deps, { ...sale, sold_at: null }));
	must(
		await recordReturn(w.deps, {
			sale_id,
			quantity: 1,
			refund_minor: 11300,
			currency: null,
			reason: "faulty",
		}),
	);
	w.deps.clock.advance(31 * DAY);
	const later = await resaleDesk(w.deps);
	expect(later.months).toEqual([
		{
			month: "2030-01",
			sales: 1,
			known: 1,
			margin_minor: 5679,
			returns: 1,
			refunded_minor: 11300,
		},
		{
			month: "2029-12",
			sales: 1,
			known: 1,
			margin_minor: 5679,
			returns: 0,
			refunded_minor: 0,
		},
	]);
	expect(later.aged).toEqual([
		{ item_id, title: "Oak chair", for_sale: 2, days: 31 },
	]);
	expect(later.holds).toMatchObject([{ ended: true }]);
	expect((await resaleDesk(w.deps, { currency: "USD" })).months).toEqual([]);
});

test("without the setting how old is too old is not known; a sale with no cost has no margin", async () => {
	await w.close();
	w = await createResaleWorld();
	const { item_id } = await stocked(w, { unit_cost_minor: null as never });
	must(
		await recordSale(w.deps, {
			item_id,
			product_request_id: null,
			contact_id: null,
			quantity: 1,
			unit_price_minor: 10000,
			currency: null,
			payment_method: "other",
			receipt: false,
			sold_at: null,
		}),
	);
	expect(await resaleDesk(w.deps)).toMatchObject({
		aged: null,
		months: [{ sales: 1, known: 0, margin_minor: 0 }],
	});
});
