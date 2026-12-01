// Moved unchanged from public_tools.test.ts (wave 2 task 12, ruling G: that file was over 400
// lines): the catalog tool cases.
import { afterEach, describe, expect, test } from "vitest";
import {
	negotiationPolicies,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import { parseMajorUnitsToCents } from "../../../src/tools/public/money_input.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
const closed = new WeakSet<CallHarness>();
afterEach(async () => {
	// Some tests reopen h with another config; each harness is closed once.
	if (h !== undefined && !closed.has(h)) {
		closed.add(h);
		await h.deps.close();
	}
});

describe("catalog tools", () => {
	async function seeded(config: unknown = {}) {
		h = await CallHarness.open({ config });
		await h.deps.db.insert(products).values([
			{
				sku: "TILE-01",
				name: "Slate Tile",
				category: "tile",
				listPriceCents: 10_000,
				currency: "CAD",
				quantityOnHand: 40,
			},
			{ sku: "TILE-02", name: "Marble Tile", category: "tile" },
		]);
	}

	test("search_products, then a quote with every cents field and the server's wording", async () => {
		await seeded({
			pricing: {
				fees: [
					{
						id: "delivery",
						label: "Delivery fee",
						amount_cents: 2500,
						applies_to: "order",
						currency: "CAD",
					},
				],
			},
		});
		const found = await h.tool("search_products", { query: "slate" });
		expect(found).toMatchObject({
			status: "ok",
			data: { products: [{ sku: "TILE-01", has_price: true }] },
		});
		expect(await h.tool("search_products", { query: "granite" })).toMatchObject(
			{ status: "unknown", code: "no_match" },
		);
		const quote = await h.tool("get_product_quote", {
			sku: "TILE-01",
			quantity: 2,
		});
		expect(quote).toMatchObject({
			status: "ok",
			data: {
				unit_price_cents: 10_000,
				subtotal_cents: 20_000,
				total_cents: null,
				currency: "CAD",
			},
		});
		expect(quote.speak).toContain("$100.00 each");
		expect(quote.speak).toContain("delivery fee of $25.00");
		expect(quote.speak).toMatch(
			/plus applicable taxes.* Prices are confirmed in writing\.$/,
		);
		expect(
			await h.tool("get_product_quote", { sku: "TILE-02", quantity: 1 }),
		).toMatchObject({ status: "unknown", code: "price_unknown" });
		expect(
			await h.tool("get_product_quote", { sku: "NONE", quantity: 1 }),
		).toMatchObject({ status: "unknown", code: "unknown_product" });
	});

	test("request_product_hold needs a confirmed contact and says it is only a request", async () => {
		await seeded();
		expect(
			await h.tool("request_product_hold", { sku: "TILE-01", quantity: 3 }),
		).toMatchObject({ code: "needs_contact_details" });
		await h.saveContact();
		const result = await h.proposeAndConfirm("request_product_hold", {
			sku: "TILE-01",
			quantity: 3,
		});
		expect(result.status).toBe("ok");
		expect(result.speak).toMatch(/not a guaranteed reservation/);
		expect(await h.deps.db.select().from(productRequests)).toHaveLength(1);
	});

	test("evaluate_offer: string parsing of the price, disabled wording, and stopped after a transfer request", async () => {
		await seeded();
		for (const bad of ["85.555", "-5", "abc", "1e3", 1e21, "0"]) {
			expect(
				await h.tool("evaluate_offer", {
					sku: "TILE-01",
					quantity: 1,
					offered_unit_price: bad,
				}),
			).toMatchObject({ status: "needs_correction", code: "invalid_amount" });
		}
		// F-7 S-1 (D-145): evaluate_offer evaluates only a figure the caller said.
		await h.callerSays("Would you do $90 for one?");
		const disabled = await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 1,
			offered_unit_price: "90",
		});
		expect(disabled).toMatchObject({
			status: "unavailable",
			code: "negotiation_disabled",
		});
		expect(disabled.speak).toMatch(/pass your offer to the owner/);

		await h.deps.db.insert(negotiationPolicies).values({
			version: 1,
			status: "active",
			approvedBy: "owner",
			approvedAt: h.deps.clock.now(),
			rules: {
				version: 1,
				currency: "CAD",
				category_rules: {
					tile: { minimum_price_cents: 8_100, max_discount_bps: 1_900 },
				},
				required_terms: { validity_days: 7 },
				approval: "owner_required",
			},
		});
		// D-145 (2026-11-30, test-day F-7): under owner_required a below-target offer gets no
		// counter price. Was code "counter", data.unit_price_cents 10000 and "The best I can offer
		// is $100.00 each, which comes to $300.00 for 3. ..."; now the owner decides and only the
		// caller's own offer is repeated, with no amount in data.
		await h.callerSays("I'd pay $80 each for three.");
		const counter = await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 3,
			offered_unit_price: "80",
		});
		expect(counter).toMatchObject({
			status: "ok",
			code: "owner_decides",
			data: {
				decision: "escalate",
				requires_owner_approval: true,
				allowed_amounts_cents: [],
			},
		});
		expect(counter.data?.unit_price_cents).toBeUndefined();
		expect(counter.data?.total_cents).toBeUndefined();
		expect(counter.speak).toBe(
			"I can't change the price myself; the owner decides on any price change. I've passed your offer of $80.00 each for 3 to the owner, who will review it and get back to you.",
		);
		expect(counter.speak).not.toMatch(/best I can offer|\$100\.00|\$300\.00/);
		expect(JSON.stringify(counter)).not.toMatch(/8100|81\.00/);
		await h.callerSays("Okay, $100 each for the three.");
		const accept = await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 3,
			offered_unit_price: 100,
		});
		expect(accept).toMatchObject({ status: "ok", code: "proposed_agreement" });
		expect(accept.speak).toMatch(
			/owner needs to confirm it before it's final\. Prices are confirmed in writing\.$/,
		);
		await h.tool("transfer_to_human", { reason: "caller_request" });
		expect(
			await h.tool("evaluate_offer", {
				sku: "TILE-01",
				quantity: 3,
				offered_unit_price: 100,
			}),
		).toMatchObject({ status: "refused", code: "negotiation_stopped" });
	});

	test("parseMajorUnitsToCents does exact string conversion", () => {
		expect(parseMajorUnitsToCents("85")).toEqual({ ok: true, value: 8500 });
		expect(parseMajorUnitsToCents("85.5")).toEqual({ ok: true, value: 8550 });
		expect(parseMajorUnitsToCents(0.29)).toEqual({ ok: true, value: 29 });
		expect(parseMajorUnitsToCents("$1,249.99")).toEqual({
			ok: true,
			value: 124_999,
		});
		expect(parseMajorUnitsToCents(0.1 + 0.2).ok).toBe(false);
	});
});
