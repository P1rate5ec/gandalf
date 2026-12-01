// r2-money-leads $4 (CORE-4) and $2 (CORE-5), service and tool halves.
// $4: an offer above list is accepted at the LIST price: spoken, stored on the negotiation event
// and on the pending approval; the event records that the offer exceeded list.
// $2: a fee in another currency than the product refuses the quote as pricing_misconfigured.
import { afterEach, describe, expect, test } from "vitest";
import {
	negotiationEvents,
	negotiationPolicies,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import { getQuote } from "../../../src/services/catalog.js";
import { CallHarness } from "./harness.js";

const LIST = 10_000;
const QUANTITY = 3;
const POLICY = {
	version: 1,
	currency: "CAD",
	category_rules: {
		tile: { minimum_price_cents: 8_100, max_discount_bps: 1_900 },
	},
	required_terms: { validity_days: 7, deposit_bps: 2_500 },
	approval: "owner_required",
	max_counter_rounds: 2,
};

let h: CallHarness;
/** A harness whose config was refused never opened: only an open one is closed. */
let isOpen = false;
afterEach(async () => {
	if (isOpen) await h.deps.close();
	isOpen = false;
});

async function open(withPolicy: boolean, config: unknown = {}): Promise<void> {
	h = await CallHarness.open({ config });
	isOpen = true;
	await h.deps.db.insert(products).values([
		{
			sku: "TILE-01",
			name: "Slate Tile",
			category: "tile",
			listPriceCents: LIST,
			currency: "CAD",
			quantityOnHand: 40,
		},
		{
			sku: "US-01",
			name: "US Tile",
			category: "tile",
			listPriceCents: LIST,
			currency: "USD",
			quantityOnHand: 40,
		},
	]);
	if (withPolicy)
		await h.deps.db.insert(negotiationPolicies).values({
			version: 1,
			status: "active",
			approvedBy: "owner",
			approvedAt: h.deps.clock.now(),
			rules: POLICY,
		});
}

/** The reasons stored on a negotiation event; [] when there is no event or no reasons. */
function reasonsOf(result: unknown): unknown {
	return (result as { reasons?: unknown } | undefined)?.reasons ?? [];
}

/** F-7 S-1 (D-145): the caller says the figure first; `evaluate_offer` evaluates only theirs. */
async function offer(price: string) {
	await h.callerSays(`I'll give you $${price} each for the three.`);
	return h.tool("evaluate_offer", {
		sku: "TILE-01",
		quantity: QUANTITY,
		offered_unit_price: price,
	});
}

const ABOVE = [
	["one cent above list", "100.01", 10_001],
	["ten times list", "1000", 100_000],
] as const;

describe("$4 an above-list offer is accepted at the list price", () => {
	test.each(ABOVE)(
		"%s: the caller hears the list price, never the offer",
		async (_n, price, cents) => {
			await open(true);
			const result = await offer(price);
			expect(result).toMatchObject({
				status: "ok",
				code: "proposed_agreement",
				data: { unit_price_cents: LIST, total_cents: LIST * QUANTITY },
			});
			expect(result.speak).toContain("$100.00 each, for a total of $300.00");
			expect(JSON.stringify(result)).not.toContain(String(cents));
		},
	);

	test.each(ABOVE)(
		"%s: the negotiation event keeps the real offer, carries the list figures in its result and flags the offer",
		async (_n, price, cents) => {
			await open(true);
			await offer(price);
			const [event] = await h.deps.db.select().from(negotiationEvents);
			expect(event?.decision).toBe("accept");
			expect(event?.offeredUnitPriceCents).toBe(cents);
			expect(event?.result).toMatchObject({
				unit_price_cents: LIST,
				total_cents: LIST * QUANTITY,
			});
			expect(reasonsOf(event?.result)).toContain("offer_above_list");
		},
	);

	test.each(ABOVE)(
		"%s: the pending approval is at the list price",
		async (_n, price) => {
			await open(true);
			await offer(price);
			const requests = await h.deps.db.select().from(productRequests);
			expect(requests).toHaveLength(1);
			expect(requests[0]).toMatchObject({
				kind: "proposed_agreement",
				status: "pending_owner_approval",
				unitPriceCents: LIST,
			});
			expect(requests[0]?.terms).toMatchObject({
				total_cents: LIST * QUANTITY,
			});
		},
	);

	test("guard: an offer exactly at list is unchanged", async () => {
		await open(true);
		const result = await offer("100");
		expect(result).toMatchObject({
			code: "proposed_agreement",
			data: { unit_price_cents: LIST, total_cents: LIST * QUANTITY },
		});
		const [event] = await h.deps.db.select().from(negotiationEvents);
		expect(reasonsOf(event?.result)).toEqual(["offer_meets_target"]);
	});

	test.each(ABOVE)(
		"guard: with no active policy, %s is still declined to negotiate",
		async (_n, price) => {
			await open(false);
			const result = await offer(price);
			expect(result).toMatchObject({
				status: "unavailable",
				code: "negotiation_disabled",
			});
			expect(result.data?.unit_price_cents).toBeUndefined();
			expect(await h.deps.db.select().from(productRequests)).toHaveLength(0);
			const events = await h.deps.db.select().from(negotiationEvents);
			expect(events.map((e) => e.decision)).toEqual(["disabled"]);
		},
	);
});

const CAD_FEE = {
	pricing: {
		tax: { mode: "included" },
		fees: [
			{
				id: "delivery",
				label: "Delivery fee",
				amount_cents: 2_500,
				applies_to: "order",
				currency: "CAD",
			},
		],
	},
};

describe("$2 a fee in another currency than the product is pricing_misconfigured", () => {
	test("getQuote: a CAD fee on a USD product is pricing_misconfigured", async () => {
		await open(false, CAD_FEE);
		const quoted = await getQuote(h.deps, {
			call_id: h.callId,
			sku: "US-01",
			quantity: 1,
		});
		expect(quoted).toEqual({
			ok: false,
			error: { code: "pricing_misconfigured" },
		});
	});

	test("get_product_quote: the existing pricing_not_configured outcome, with no total spoken", async () => {
		await open(false, CAD_FEE);
		const result = await h.tool("get_product_quote", {
			sku: "US-01",
			quantity: 1,
		});
		expect(result).toEqual({
			status: "unavailable",
			code: "pricing_not_configured",
		});
	});

	test("guard: the same fee on a CAD product is quoted with the fee in the total", async () => {
		await open(false, CAD_FEE);
		const result = await h.tool("get_product_quote", {
			sku: "TILE-01",
			quantity: 1,
		});
		expect(result).toMatchObject({
			status: "ok",
			data: { total_cents: 12_500, currency: "CAD" },
		});
	});
});
