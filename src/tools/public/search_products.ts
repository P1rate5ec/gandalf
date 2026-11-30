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
	tier: 0,
	async execute(ctx, input) {
		const found = await searchProducts(ctx.deps, input.query);
		if (found.length === 0)
			return { status: "unknown", code: "no_match", data: { products: [] } };
		// C9: a product with no category on file says nothing about one (no null field).
		const products = found.map(({ category, ...product }) =>
			category === null ? product : { ...product, category },
		);
		return { status: "ok", data: { products } };
	},
});
