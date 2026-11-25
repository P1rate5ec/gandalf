import { asc, eq } from "drizzle-orm";
import { products } from "../../db/schema.js";
import { formatMoneyForSpeech } from "../../domain/pricing/index.js";
import type { ServiceDeps } from "../deps.js";

/*
 * The catalogue as the website shows it: active products, and only what the catalogue says. A
 * product with no price has none here. Stock is "in" or "out"; how much there is stays inside.
 */

export interface SiteProduct {
	readonly sku: string;
	readonly name: string;
	readonly description: string | null;
	readonly category: string | null;
	readonly price: string | null;
	readonly stock: "in" | "out" | "unknown";
}

const MAX_SHOWN = 500;

export async function listSiteProducts(
	deps: ServiceDeps,
): Promise<SiteProduct[]> {
	const rows = await deps.db
		.select()
		.from(products)
		.where(eq(products.isActive, true))
		.orderBy(asc(products.category), asc(products.name))
		.limit(MAX_SHOWN);
	return rows.map((row) => ({
		sku: row.sku,
		name: row.name,
		description: row.description,
		category: row.category,
		price:
			row.listPriceCents === null || row.currency === null
				? null
				: formatMoneyForSpeech(row.listPriceCents, row.currency),
		stock:
			row.quantityOnHand === null || row.quantityOnHand < 0
				? "unknown"
				: row.quantityOnHand === 0
					? "out"
					: "in",
	}));
}
