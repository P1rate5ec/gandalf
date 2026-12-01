// r2-money-leads $1 (CORE-3), tool boundary: a public tool refuses a value above the money limit
// with a typed refusal before any database write and never surfaces a driver error; an over-limit
// offer is not lost (follow-up wording, an owner task and an audit record for the call).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	negotiationEvents,
	negotiationPolicies,
	productRequests,
	products,
	tasks,
} from "../../../src/db/schema.js";
import { evaluateOffer } from "../../../src/services/negotiation.js";
import { CallHarness } from "./harness.js";

const INT4_MAX = 2_147_483_647;
/** INT4_MAX cents and one cent more, written as a caller would say them. */
const AT_LIMIT = "21474836.47";
const OVER_LIMIT = "21474836.48";
/** The tool schema's current maximum: 12 dollar digits. */
const TWELVE_DIGITS = "999999999999.99";

const POLICY = {
	version: 1,
	currency: "CAD",
	category_rules: {
		tile: { minimum_price_cents: 8_100, max_discount_bps: 1_900 },
		slab: { minimum_price_cents: 8_000_000, max_discount_bps: 1_900 },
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
			listPriceCents: 10_000,
			currency: "CAD",
			quantityOnHand: 40,
		},
		{
			// $100,000 each: in range alone, out of range times a large quantity.
			sku: "SLAB-01",
			name: "Granite Slab",
			category: "slab",
			listPriceCents: 10_000_000,
			currency: "CAD",
			quantityOnHand: 5,
		},
		{
			sku: "MAX-01",
			name: "Limit Item",
			category: "slab",
			listPriceCents: INT4_MAX,
			currency: "CAD",
			quantityOnHand: 1,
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

async function counts(): Promise<{ events: number; requests: number }> {
	const events = await h.deps.db.select().from(negotiationEvents);
	const requests = await h.deps.db.select().from(productRequests);
	return { events: events.length, requests: requests.length };
}

async function taskKinds(): Promise<string[]> {
	const rows = await h.deps.db
		.select({ kind: tasks.kind })
		.from(tasks)
		.where(eq(tasks.callId, h.callId));
	return rows.map((row) => row.kind);
}

/**
 * F-7 S-1 (D-145): `evaluate_offer` evaluates only a figure the caller said, so every offer
 * here is said by the caller first, as a caller would say it.
 */
async function callerOffers(price: string): Promise<void> {
	await h.callerSays(`I'll pay $${price} each.`);
}

const OVER = [
	["limit + 1 cent, active policy", OVER_LIMIT, true],
	["limit + 1 cent, no policy", OVER_LIMIT, false],
	["12 dollar digits, active policy", TWELVE_DIGITS, true],
	["12 dollar digits, no policy", TWELVE_DIGITS, false],
] as const;

describe("$1 evaluate_offer: an over-limit offer is refused and never lost", () => {
	test.each(OVER)(
		"%s: a typed refusal with the follow-up wording, not an error",
		async (_n, price, withPolicy) => {
			await open(withPolicy);
			await callerOffers(price);
			const result = await h.tool("evaluate_offer", {
				sku: "TILE-01",
				quantity: 1,
				offered_unit_price: price,
			});
			expect(result.status).toBe("refused");
			expect(result.code).toBe("amount_over_limit");
			expect(result.speak).toMatch(/follow up|get back to you/);
			expect(JSON.stringify(result)).not.toMatch(/out of range|integer/);
		},
	);

	test.each(OVER)(
		"%s: no negotiation row is written, and nothing fails half-way",
		async (_n, price, withPolicy) => {
			await open(withPolicy);
			const before = await counts();
			await callerOffers(price);
			await h.tool("evaluate_offer", {
				sku: "TILE-01",
				quantity: 1,
				offered_unit_price: price,
			});
			expect(before).toEqual({ events: 0, requests: 0 });
			expect(await counts()).toEqual({ events: 0, requests: 0 });
			expect(await h.auditActions()).not.toContain("tool_failed");
		},
	);

	test.each(OVER)(
		"%s: an owner task and an audit record exist for the call",
		async (_n, price, withPolicy) => {
			await open(withPolicy);
			await callerOffers(price);
			await h.tool("evaluate_offer", {
				sku: "TILE-01",
				quantity: 1,
				offered_unit_price: price,
			});
			expect(await taskKinds()).toContain("offer_review");
			expect(await h.auditActions()).toContain("negotiation_offer_over_limit");
		},
	);

	test("the service itself never throws a driver error for an over-limit offer", async () => {
		await open(true);
		const evaluated = evaluateOffer(h.deps, {
			call_id: h.callId,
			sku: "TILE-01",
			quantity: 1,
			offered_unit_price_cents: INT4_MAX + 1,
			claimed_conditions: [],
			bundle_skus: [],
		});
		await expect(evaluated).resolves.toBeDefined();
		expect(await counts()).toEqual({ events: 0, requests: 0 });
	});

	test("guard (lookup order): an over-limit offer for an unknown sku is unknown_product and writes nothing", async () => {
		await open(true);
		await callerOffers(OVER_LIMIT);
		const result = await h.tool("evaluate_offer", {
			sku: "NOPE-99",
			quantity: 1,
			offered_unit_price: OVER_LIMIT,
		});
		expect(result).toEqual({ status: "unknown", code: "unknown_product" });
		expect(await counts()).toEqual({ events: 0, requests: 0 });
		expect(await taskKinds()).toEqual([]);
		expect(await h.auditActions()).not.toContain(
			"negotiation_offer_over_limit",
		);
	});

	test("guard: an offer exactly at the limit is evaluated and recorded", async () => {
		await open(true);
		await callerOffers(AT_LIMIT);
		const result = await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 1,
			offered_unit_price: AT_LIMIT,
		});
		expect(result.status).toBe("ok");
		const events = await h.deps.db.select().from(negotiationEvents);
		expect(events.map((e) => e.offeredUnitPriceCents)).toEqual([INT4_MAX]);
	});
});

describe("$1 a line total above the limit is refused while each factor is in range", () => {
	test("evaluate_offer: $100,000 x 1,000 at list escalates; no proposed agreement is stored", async () => {
		await open(true);
		const before = await counts();
		await callerOffers("100,000");
		const result = await h.tool("evaluate_offer", {
			sku: "SLAB-01",
			quantity: 1_000,
			offered_unit_price: "100000",
		});
		expect(result).toMatchObject({ status: "ok", code: "escalated" });
		expect(result.data?.total_cents).toBeUndefined();
		expect(before).toEqual({ events: 0, requests: 0 });
		expect(await counts()).toEqual({ events: 1, requests: 0 });
		expect(await taskKinds()).toContain("offer_review");
	});

	test("get_product_quote: $100,000 x 100,000 is not quoted, and no total is spoken", async () => {
		await open(false, { pricing: { tax: { mode: "added", rate_bps: 1300 } } });
		const result = await h.tool("get_product_quote", {
			sku: "SLAB-01",
			quantity: 100_000,
		});
		expect(result.status).toBe("unavailable");
		expect(result.speak).toBeUndefined();
		expect(JSON.stringify(result)).not.toMatch(/1000000000000|1130000000000/);
	});

	test("guard: a quote whose total is exactly the limit is given", async () => {
		await open(false, { pricing: { tax: { mode: "included" } } });
		const result = await h.tool("get_product_quote", {
			sku: "MAX-01",
			quantity: 1,
		});
		expect(result).toMatchObject({
			status: "ok",
			data: { total_cents: INT4_MAX },
		});
	});
});

describe("$1 guard: a quantity above the limit is refused by every quantity tool before any write", () => {
	test.each([
		["get_product_quote", { sku: "TILE-01", quantity: INT4_MAX + 1 }],
		["request_product_hold", { sku: "TILE-01", quantity: INT4_MAX + 1 }],
		[
			"evaluate_offer",
			{ sku: "TILE-01", quantity: INT4_MAX + 1, offered_unit_price: "90" },
		],
	] as const)("%s", async (name, args) => {
		await open(true);
		await callerOffers("90");
		const result = await h.tool(name, args);
		expect(result.status).toBe("needs_correction");
		expect(await counts()).toEqual({ events: 0, requests: 0 });
		expect(await h.actionCount()).toBe(0);
	});
});
