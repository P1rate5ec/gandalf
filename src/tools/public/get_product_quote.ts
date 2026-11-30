import { z } from "zod";
import { describeQuoteForSpeech } from "../../domain/pricing/index.js";
import { getQuote } from "../../services/catalog.js";
import { withQuoteLine } from "../outcome_lines.js";
import { defineTool } from "../registry.js";
import { describe, shortText } from "./common.js";

const args = z.strictObject({
	sku: shortText(64).describe("A sku returned by search_products."),
	quantity: z.int().min(1).max(100_000),
});

export const getProductQuoteTool = defineTool({
	name: "get_product_quote",
	scope: "public",
	description: describe(
		"Price a quantity of one catalog product with every configured fee and tax. Do not compute or round amounts yourself.",
		"Status unknown means the product or its price is not on file: say someone will follow up (a task has been created).",
	),
	args,
	tier: 0,
	async execute(ctx, input) {
		const quoted = await getQuote(ctx.deps, {
			call_id: ctx.call.call_id,
			sku: input.sku,
			quantity: input.quantity,
		});
		if (!quoted.ok) {
			if (
				quoted.error.code === "unknown_product" ||
				quoted.error.code === "price_unknown"
			) {
				return { status: "unknown", code: quoted.error.code };
			}
			return { status: "unavailable", code: "pricing_not_configured" };
		}
		const { quote, product_name } = quoted.value;
		return {
			status: "ok",
			// C9: no echo of the model's sku and no internal fee id; every amount unchanged.
			// total_cents stays null when tax is unknown (a total is never guessed).
			data: {
				name: product_name,
				quantity: quote.quantity,
				unit_price_cents: quote.unit_price_cents,
				subtotal_cents: quote.subtotal_cents,
				fees: quote.fees.map(({ label, amount_cents }) => ({
					label,
					amount_cents,
				})),
				tax: quote.tax,
				total_cents: quote.total_cents,
				currency: quote.currency,
				availability: quote.availability,
			},
			speak: withQuoteLine(
				ctx.deps.config,
				describeQuoteForSpeech(quote, product_name),
			),
		};
	},
});
