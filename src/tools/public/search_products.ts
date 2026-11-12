import { z } from "zod";
import { searchProducts } from "../../services/catalog.js";
import { defineTool } from "../registry.js";
import { describe, shortText } from "./common.js";

export const searchProductsTool = defineTool({
	name: "search_products",
	scope: "public",
	description: describe(
		"Search the product catalog by name, sku or category. Returns sku, name, category and availability, never prices: use get_product_quote for a price.",
	),
	args: z.strictObject({
		query: shortText(100).describe("What the caller is looking for."),
	}),
	consequential: false,
	async execute(ctx, input) {
		const found = await searchProducts(ctx.deps, input.query);
		if (found.length === 0)
			return { status: "unknown", code: "no_match", data: { products: [] } };
		return { status: "ok", data: { products: found } };
	},
});
