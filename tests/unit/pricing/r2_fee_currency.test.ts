// r2-money-leads $2 (CORE-5), domain half: a fee carries its own ISO-4217 currency and is never
// added to a product priced in another currency; the quote is refused as currency_mismatch.
import { describe, expect, test } from "vitest";
import {
	type QuoteProductInput,
	quoteProduct,
} from "../../../src/domain/pricing/index.js";

const USD_PRODUCT: QuoteProductInput["product"] = {
	sku: "U-1",
	name: "US item",
	list_price_cents: 10_000,
	currency: "USD",
	quantity_on_hand: 5,
	is_active: true,
};

type Fee = QuoteProductInput["fees"][number];
const fee = (
	currency: string,
	applies_to: Fee["applies_to"] = "order",
): Fee => ({
	id: "delivery",
	label: "Delivery fee",
	amount_cents: 2_500,
	applies_to,
	currency,
});

const TAXES: QuoteProductInput["tax"][] = [
	{ mode: "included" },
	{ mode: "unknown" },
	{ mode: "added", rate_bps: 1300 },
];

describe("$2 currencies are never mixed in a quote", () => {
	test.each(TAXES)(
		"an order fee in CAD on a USD product is currency_mismatch (tax %o)",
		(tax) => {
			const r = quoteProduct({
				product: USD_PRODUCT,
				quantity: 1,
				tax,
				fees: [fee("CAD")],
			});
			expect(r).toMatchObject({
				ok: false,
				error: { code: "currency_mismatch" },
			});
		},
	);

	test("a per-unit fee in another currency is currency_mismatch", () => {
		const r = quoteProduct({
			product: USD_PRODUCT,
			quantity: 4,
			tax: { mode: "included" },
			fees: [fee("CAD", "unit")],
		});
		expect(r).toMatchObject({
			ok: false,
			error: { code: "currency_mismatch" },
		});
	});

	test("one mismatched fee among matching ones refuses the whole quote", () => {
		const r = quoteProduct({
			product: USD_PRODUCT,
			quantity: 1,
			tax: { mode: "included" },
			fees: [fee("USD"), { ...fee("EUR"), id: "eco" }],
		});
		expect(r).toMatchObject({
			ok: false,
			error: { code: "currency_mismatch" },
		});
	});

	test("guard: a fee in the product's currency is added to the total", () => {
		const r = quoteProduct({
			product: USD_PRODUCT,
			quantity: 1,
			tax: { mode: "included" },
			fees: [fee("USD")],
		});
		expect(r).toMatchObject({
			ok: true,
			value: { total_cents: 12_500, currency: "USD" },
		});
	});
});
