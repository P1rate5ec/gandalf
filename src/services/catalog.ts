import { and, eq, ilike, or } from "drizzle-orm";
import { productRequests, products } from "../db/schema.js";
import {
	type Availability,
	type CatalogProduct,
	type Quote,
	quoteProduct,
} from "../domain/pricing/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { getReachableContactForCall } from "./contacts.js";
import { inTransaction, lockCall, type ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";

export type ProductRow = typeof products.$inferSelect;

export interface ProductSummary {
	sku: string;
	name: string;
	category: string | null;
	availability: Availability;
	has_price: boolean;
}

const MAX_QUERY = 100;

function availabilityOf(onHand: number | null): Availability {
	if (onHand === null || onHand < 0) return "unknown";
	return onHand === 0 ? "out_of_stock" : "in_stock";
}

/** Escape LIKE wildcards so caller text is matched literally. */
function likePattern(query: string): string {
	return `%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** Active products whose name, sku or category contains the query. Never a price. */
export async function searchProducts(
	deps: ServiceDeps,
	query: string,
	limit = 5,
): Promise<ProductSummary[]> {
	const text = query.trim().slice(0, MAX_QUERY);
	if (text.length === 0 || /^[%_\\\s]+$/.test(text)) return [];
	const pattern = likePattern(text);
	const rows = await deps.db
		.select()
		.from(products)
		.where(
			and(
				eq(products.isActive, true),
				or(
					ilike(products.name, pattern),
					ilike(products.sku, pattern),
					ilike(products.category, pattern),
				),
			),
		)
		.orderBy(products.name)
		.limit(Math.min(Math.max(1, limit), 20));
	return rows.map((row) => ({
		sku: row.sku,
		name: row.name,
		category: row.category,
		availability: availabilityOf(row.quantityOnHand),
		has_price: row.listPriceCents !== null && row.currency !== null,
	}));
}

/** Active product by exact sku. */
export async function findActiveProduct(
	deps: ServiceDeps,
	sku: string,
): Promise<ProductRow | undefined> {
	const [row] = await deps.db
		.select()
		.from(products)
		.where(and(eq(products.sku, sku.trim()), eq(products.isActive, true)));
	return row;
}

/** The active catalog as the negotiation policy check reads it; a missing category is "". */
export async function listActiveCatalogForPolicyCheck(
	deps: ServiceDeps,
): Promise<CatalogProduct[]> {
	const rows = await deps.db
		.select({
			sku: products.sku,
			category: products.category,
			list_price_cents: products.listPriceCents,
		})
		.from(products)
		.where(eq(products.isActive, true));
	return rows.map((row) => ({ ...row, category: row.category ?? "" }));
}

export type QuoteFailure =
	| { code: "unknown_product" }
	| { code: "price_unknown" }
	| { code: "pricing_misconfigured" }
	| { code: "quote_failed"; reason: string };

async function inquiryTask(
	deps: ServiceDeps,
	call_id: string,
	sku: string,
	reason: string,
): Promise<void> {
	await upsertTaskForCall(deps, call_id, {
		kind: "product_inquiry",
		title: `Product inquiry: ${sku.slice(0, 64)}`,
		body: `The caller asked about this product; ${reason}.`,
		match: "kind_and_title",
	});
}

/**
 * Quote from the catalog with configured tax and fees (R-09). Unknowns become a
 * product-inquiry task. A fee in another currency than the product (D-026), an invalid
 * fee or an invalid tax is pricing_misconfigured; an amount past the money limit is
 * quote_failed (amount_overflow). No total is invented for either.
 */
export async function getQuote(
	deps: ServiceDeps,
	input: { call_id: string; sku: string; quantity: number },
): Promise<Result<{ quote: Quote; product_name: string }, QuoteFailure>> {
	const product = await findActiveProduct(deps, input.sku);
	if (product === undefined) {
		await inquiryTask(
			deps,
			input.call_id,
			input.sku,
			"it is not in the active catalog",
		);
		return err({ code: "unknown_product" });
	}
	// The configuration schema guarantees each fee's applies_to and currency (D-026).
	const fees = deps.config.pricing.fees.map((fee) => ({
		id: fee.id,
		label: fee.label,
		amount_cents: fee.amount_cents,
		applies_to: fee.applies_to,
		currency: fee.currency,
	}));
	const tax = deps.config.pricing.tax;
	const quote = quoteProduct({
		product: {
			sku: product.sku,
			name: product.name,
			list_price_cents: product.listPriceCents,
			currency: product.currency,
			quantity_on_hand: product.quantityOnHand,
			is_active: product.isActive,
		},
		quantity: input.quantity,
		tax:
			tax.rate_bps === undefined
				? { mode: tax.mode }
				: { mode: tax.mode, rate_bps: tax.rate_bps },
		fees,
	});
	if (!quote.ok) {
		if (
			quote.error.code === "price_unknown" ||
			quote.error.code === "currency_unknown"
		) {
			await inquiryTask(deps, input.call_id, product.sku, "no price is set");
			return err({ code: "price_unknown" });
		}
		if (
			quote.error.code === "invalid_fee" ||
			quote.error.code === "invalid_tax" ||
			quote.error.code === "currency_mismatch"
		) {
			return err({ code: "pricing_misconfigured" });
		}
		return err({ code: "quote_failed", reason: quote.error.code });
	}
	return ok({ quote: quote.value, product_name: product.name });
}

/**
 * A hold is a request to the owner, never a reservation. P6b-1: a repeat on the same call (same
 * contact, product and quantity, still awaiting the owner) adds nothing and returns that request
 * with `already_requested`; the call's lock makes concurrent repeats see each other.
 */
export async function requestHold(
	deps: ServiceDeps,
	input: { call_id: string; contact_id: string; sku: string; quantity: number },
): Promise<
	Result<
		{
			product_request_id: string;
			product_name: string;
			already_requested?: true;
		},
		{ code: "unknown_product" | "contact_not_confirmed" }
	>
> {
	const confirmed = await getReachableContactForCall(deps, input.call_id);
	if (confirmed === undefined || confirmed.contact_id !== input.contact_id) {
		return err({ code: "contact_not_confirmed" });
	}
	const product = await findActiveProduct(deps, input.sku);
	if (product === undefined) return err({ code: "unknown_product" });
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, input.call_id);
		const [existing] = await tx
			.select({ id: productRequests.id })
			.from(productRequests)
			.where(
				and(
					eq(productRequests.callId, input.call_id),
					eq(productRequests.contactId, input.contact_id),
					eq(productRequests.productId, product.id),
					eq(productRequests.quantity, input.quantity),
					eq(productRequests.kind, "hold"),
					eq(productRequests.status, "pending_owner_approval"),
				),
			)
			.limit(1);
		if (existing !== undefined)
			return ok({
				product_request_id: existing.id,
				product_name: product.name,
				already_requested: true as const,
			});
		const id = txDeps.ids.uuid();
		await tx.insert(productRequests).values({
			id,
			contactId: input.contact_id,
			callId: input.call_id,
			productId: product.id,
			quantity: input.quantity,
			kind: "hold",
			status: "pending_owner_approval",
			createdAt: now,
			updatedAt: now,
		});
		await upsertTaskForCall(txDeps, input.call_id, {
			kind: "follow_up",
			title: `Hold request: ${input.quantity} x ${product.sku}`,
			body: "The caller asked for these items to be held. It is a request awaiting your approval.",
			contact_id: input.contact_id,
			match: "kind_and_title",
		});
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "hold_requested",
			entity_type: "product_request",
			entity_id: id,
			call_id: input.call_id,
			data: { sku: product.sku, quantity: input.quantity },
			at: now,
		});
		return ok({ product_request_id: id, product_name: product.name });
	});
}
