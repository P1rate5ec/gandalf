import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
	contacts,
	outboundMessages,
	productRequests,
	products,
	stockItems,
	stockReturns,
	stockSales,
} from "../../db/schema.js";
import {
	computeSale,
	formatMoneyForSpeech,
	MAX_AMOUNT_MINOR_UNITS,
	type SaleMoney,
} from "../../domain/pricing/index.js";
import { MAX_STOCK } from "../../domain/resale/stock.js";
import { type DbOrTx, inTransaction, isUuid, type Tx } from "../deps.js";
import {
	audit,
	done,
	lockItem,
	NO_ITEM,
	no,
	type ResaleDeps,
	type ResaleResult,
	type StockItem,
} from "./common.js";
import { move } from "./movement.js";
import { heldFor, lockRequest } from "./requests.js";

/*
 * A sale is what the owner says happened. The money is worked out in domain/pricing; the
 * payment method is one of a few words and there is nowhere to put a card number.
 */

export const PAYMENT_METHODS = [
	"cash",
	"e_transfer",
	"card_terminal",
	"cheque",
	"bank_transfer",
	"not_paid_yet",
	"other",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

const PAID_BY: Readonly<Record<PaymentMethod, string>> = {
	cash: "Paid in cash.",
	e_transfer: "Paid by e-transfer.",
	card_terminal: "Paid by card at the terminal.",
	cheque: "Paid by cheque.",
	bank_transfer: "Paid by bank transfer.",
	not_paid_yet: "Not paid yet.",
	other: "",
};

export const RETURN_REASONS = [
	"faulty",
	"not_as_described",
	"changed_mind",
	"wrong_item",
	"other",
] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

export interface SaleInput {
	readonly item_id: string;
	/** The request it answers; null: the buyer's one approved request, or none. */
	readonly product_request_id: string | null;
	readonly contact_id: string | null;
	readonly quantity: number;
	readonly unit_price_minor: number;
	/** Null: the item's; another than the item's is refused. */
	readonly currency: string | null;
	readonly payment_method: PaymentMethod;
	/** Null: now. */
	readonly sold_at: Date | null;
	/** Draft the receipt to the buyer's address on record. */
	readonly receipt: boolean;
}

export interface SaleOutcome {
	readonly sale_id: string;
	readonly money: SaleMoney;
	readonly currency: string;
	readonly receipt_text: string;
	readonly receipt_message_id: string | null;
	readonly product_request_id: string | null;
}

type Request = typeof productRequests.$inferSelect;

async function requestFor(
	tx: Tx,
	input: SaleInput,
	product_id: string,
): Promise<ResaleResult<Request | null>> {
	if (input.product_request_id !== null) {
		const row = await lockRequest(tx, input.product_request_id);
		if (row === undefined || row.productId !== product_id)
			return no("not_found", "There is no such request for that item.");
		if (row.status !== "approved" && row.status !== "pending_owner_approval")
			return no("invalid_transition", `The request is ${row.status}.`);
		if (
			input.contact_id !== null &&
			row.contactId !== null &&
			row.contactId !== input.contact_id
		)
			return no("other_contact", "That request is another buyer's.");
		return done(row);
	}
	if (input.contact_id === null) return done(null);
	const open = await tx
		.select()
		.from(productRequests)
		.where(
			and(
				eq(productRequests.contactId, input.contact_id),
				eq(productRequests.productId, product_id),
				eq(productRequests.status, "approved"),
			),
		)
		.for("update");
	if (open.length > 1)
		return no(
			"which_request",
			"That buyer has more than one approved request for it: say which.",
		);
	return done(open[0] ?? null);
}

/** The owner's sale: the units leave, the request it answers is fulfilled, a receipt is drafted. */
export async function recordSale(
	deps: ResaleDeps,
	input: SaleInput,
): Promise<ResaleResult<SaleOutcome>> {
	const { quantity } = input;
	if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_STOCK)
		return no("bad_quantity", "The count is a whole number, one or more.");
	const now = deps.clock.now();
	if (input.sold_at !== null && input.sold_at.getTime() > now.getTime())
		return no("in_the_future", "A sale is recorded after it happened.");
	const money = computeSale({
		quantity,
		unit_price_minor: input.unit_price_minor,
		tax: deps.config.pricing.tax,
	});
	if (money === null) return no("bad_amount", "The amount is out of range.");
	return inTransaction(deps, async (tx) => {
		if (!isUuid(input.item_id)) return NO_ITEM;
		const [known] = await tx
			.select({ product_id: stockItems.productId })
			.from(stockItems)
			.where(eq(stockItems.id, input.item_id));
		if (known === undefined) return NO_ITEM;
		if (known.product_id === null)
			return no("not_confirmed", "Confirm the item first.");
		/* The request before the item, as everywhere. */
		const found = await requestFor(tx, input, known.product_id);
		if (!found.ok) return found;
		const request = found.value;
		const item = await lockItem(tx, input.item_id);
		if (item === undefined) return NO_ITEM;
		const [product] = await tx
			.select()
			.from(products)
			.where(eq(products.id, known.product_id));
		const currency = product?.currency ?? item.currency;
		if (product === undefined || currency === null)
			return no("currency_unknown", "The item has no currency.");
		if (input.currency !== null && input.currency !== currency)
			return no("other_currency", `The item is priced in ${currency}.`);
		if (item.unitCostMinor !== null && item.currency !== currency)
			return no("other_currency", "Its cost is in another currency.");
		const contact_id = input.contact_id ?? request?.contactId ?? null;
		const [contact] =
			contact_id === null || !isUuid(contact_id)
				? []
				: await tx.select().from(contacts).where(eq(contacts.id, contact_id));
		if (contact_id !== null && contact === undefined)
			return no("not_found", "There is no such contact.");

		const held = request === null ? 0 : await heldFor(tx, request.id);
		const sale_id = deps.ids.uuid();
		const taken = await takeUnits(tx, deps, item, {
			quantity,
			held,
			source_id: request?.id ?? sale_id,
		});
		if (!taken) return no("not_enough", "There are not that many for sale.");
		const request_id = await fulfil(tx, deps, {
			request,
			contact_id,
			product_id: product.id,
			quantity,
			unit_price_minor: input.unit_price_minor,
			currency,
		});
		const cost =
			item.unitCostMinor === null ? null : item.unitCostMinor * quantity;
		const sold_at = input.sold_at ?? now;
		await tx.insert(stockSales).values({
			id: sale_id,
			itemId: item.id,
			productRequestId: request_id,
			contactId: contact_id,
			quantity,
			unitPriceMinor: input.unit_price_minor,
			subtotalMinor: money.subtotal_minor,
			taxMode: money.tax_mode,
			taxRateBps: money.tax_rate_bps,
			taxMinor: money.tax_minor,
			totalMinor: money.total_minor,
			netMinor: money.net_minor,
			currency,
			paymentMethod: input.payment_method,
			costMinor: cost !== null && cost <= MAX_AMOUNT_MINOR_UNITS ? cost : null,
			recordedBy: "owner",
			soldAt: sold_at,
			recordedAt: now,
		});
		const receipt_text = receiptOf(deps, {
			name: product.name,
			quantity,
			unit_price_minor: input.unit_price_minor,
			money,
			currency,
			payment_method: input.payment_method,
			sold_at,
		});
		const address = contact?.email ?? contact?.phoneE164 ?? null;
		let receipt_message_id: string | null = null;
		if (input.receipt && address !== null) {
			receipt_message_id = deps.ids.uuid();
			await tx.insert(outboundMessages).values({
				id: receipt_message_id,
				contactId: contact_id,
				channel: address.includes("@") ? "email" : "sms",
				toAddress: address,
				template: "resale_receipt",
				body: receipt_text,
				status: "pending_approval",
				idempotencyKey: `resale_receipt:${sale_id}`,
				createdAt: now,
			});
		}
		await audit(tx, deps, "sale_recorded", "stock_sale", sale_id, {
			item_id: item.id,
			quantity,
			product_request_id: request_id,
		});
		return done({
			sale_id,
			money,
			currency,
			receipt_text,
			receipt_message_id,
			product_request_id: request_id,
		});
	});
}

/** The units of the buyer's own hold first; what the hold had beyond the sale is let go. */
async function takeUnits(
	tx: Tx,
	deps: ResaleDeps,
	item: StockItem,
	input: { quantity: number; held: number; source_id: string },
): Promise<boolean> {
	const used = Math.min(input.held, input.quantity);
	const sold = await move(tx, deps, item, {
		kind: "sale",
		deltas: { on_hand: -input.quantity, held: -used, sold: input.quantity },
		source_id: input.source_id,
	});
	if (sold === false) return false;
	if (input.held > used)
		return (
			(await move(tx, deps, sold, {
				kind: "release",
				deltas: { held: used - input.held },
				source_id: input.source_id,
			})) !== false
		);
	return true;
}

/** The request is fulfilled, so follow-ups stop asking; a known buyer without one gets one. */
async function fulfil(
	tx: Tx,
	deps: ResaleDeps,
	input: {
		request: Request | null;
		contact_id: string | null;
		product_id: string;
		quantity: number;
		unit_price_minor: number;
		currency: string;
	},
): Promise<string | null> {
	const now = deps.clock.now();
	if (input.request !== null) {
		await tx
			.update(productRequests)
			.set({
				status: "fulfilled",
				contactId: input.request.contactId ?? input.contact_id,
				updatedAt: now,
			})
			.where(eq(productRequests.id, input.request.id));
		await audit(
			tx,
			deps,
			"request_fulfilled",
			"product_request",
			input.request.id,
			{ from: input.request.status },
		);
		return input.request.id;
	}
	if (input.contact_id === null) return null;
	const id = deps.ids.uuid();
	await tx.insert(productRequests).values({
		id,
		contactId: input.contact_id,
		productId: input.product_id,
		quantity: input.quantity,
		kind: "order_inquiry",
		status: "fulfilled",
		unitPriceCents: input.unit_price_minor,
		currency: input.currency,
		terms: { by: "owner_sale" },
		createdAt: now,
		updatedAt: now,
	});
	await audit(tx, deps, "request_fulfilled", "product_request", id, {
		from: null,
	});
	return id;
}

function receiptOf(
	deps: ResaleDeps,
	sale: {
		name: string;
		quantity: number;
		unit_price_minor: number;
		money: SaleMoney;
		currency: string;
		payment_method: PaymentMethod;
		sold_at: Date;
	},
): string {
	const say = (minor: number) => {
		const text = formatMoneyForSpeech(minor, sale.currency);
		return text.endsWith(sale.currency) ? text : `${text} ${sale.currency}`;
	};
	const { money } = sale;
	const zone = deps.config.locale.timezone;
	const date =
		zone === undefined
			? `${sale.sold_at.toISOString().slice(0, 10)} (UTC)`
			: new Intl.DateTimeFormat("en-CA", {
					timeZone: zone,
					year: "numeric",
					month: "2-digit",
					day: "2-digit",
				}).format(sale.sold_at);
	const business = deps.config.business.name;
	return [
		business === undefined ? "Receipt" : `Receipt from ${business}`,
		`Date: ${date}`,
		`${sale.quantity} x ${sale.name} at ${say(sale.unit_price_minor)}: ${say(money.subtotal_minor)}`,
		money.tax_mode === "added" && money.tax_minor !== null
			? `Tax: ${say(money.tax_minor)}`
			: money.tax_mode === "included"
				? `Tax included${money.tax_minor === null ? "" : `: ${say(money.tax_minor)}`}`
				: "Tax: not stated on this receipt.",
		money.total_minor === null ? "" : `Total: ${say(money.total_minor)}`,
		PAID_BY[sale.payment_method],
	]
		.filter((part) => part !== "")
		.join("\n");
}

export async function returnedOf(
	db: DbOrTx,
	sale_id: string,
): Promise<{ quantity: number; refund_minor: number }> {
	const [row] = await db
		.select({
			quantity: sql<number>`coalesce(sum(${stockReturns.quantity}), 0)::int`,
			refund_minor: sql<string>`coalesce(sum(${stockReturns.refundMinor}::bigint), 0)::text`,
		})
		.from(stockReturns)
		.where(eq(stockReturns.saleId, sale_id));
	return {
		quantity: row?.quantity ?? 0,
		refund_minor: Number(row?.refund_minor ?? 0),
	};
}

/** Units that came back: kept apart until the owner puts them on sale again or writes them off. */
export function recordReturn(
	deps: ResaleDeps,
	input: {
		readonly sale_id: string;
		readonly quantity: number;
		readonly refund_minor: number;
		/** Null: the sale's; another than the sale's is refused. */
		readonly currency: string | null;
		readonly reason: ReturnReason;
	},
): Promise<ResaleResult<{ return_id: string; item_id: string }>> {
	return inTransaction(deps, async (tx) => {
		const NO_SALE = no("not_found", "There is no such sale.");
		if (!isUuid(input.sale_id)) return NO_SALE;
		const [sale] = await tx
			.select()
			.from(stockSales)
			.where(eq(stockSales.id, input.sale_id));
		if (sale === undefined) return NO_SALE;
		if (input.currency !== null && input.currency !== sale.currency)
			return no("other_currency", `The sale was in ${sale.currency}.`);
		/* The item's lock also keeps two returns of one sale apart. */
		const item = await lockItem(tx, sale.itemId);
		if (item === undefined) return NO_ITEM;
		const before = await returnedOf(tx, sale.id);
		if (
			!Number.isSafeInteger(input.quantity) ||
			input.quantity < 1 ||
			before.quantity + input.quantity > sale.quantity
		)
			return no("bad_quantity", "That is more than were sold.");
		/* With tax unknown there is no total; the price without tax is what is known to be paid. */
		if (
			!Number.isSafeInteger(input.refund_minor) ||
			input.refund_minor < 0 ||
			before.refund_minor + input.refund_minor >
				(sale.totalMinor ?? sale.subtotalMinor)
		)
			return no("bad_amount", "That is more than was paid.");
		const id = deps.ids.uuid();
		const moved = await move(tx, deps, item, {
			kind: "return",
			deltas: { returned: input.quantity, sold: -input.quantity },
			source_id: id,
		});
		if (moved === false)
			return no("bad_quantity", "That is more than were sold.");
		await tx.insert(stockReturns).values({
			id,
			saleId: sale.id,
			quantity: input.quantity,
			refundMinor: input.refund_minor,
			currency: sale.currency,
			reason: input.reason,
			recordedBy: "owner",
			at: deps.clock.now(),
		});
		await audit(tx, deps, "return_recorded", "stock_sale", sale.id, {
			quantity: input.quantity,
			reason: input.reason,
		});
		return done({ return_id: id, item_id: item.id });
	});
}

export function listSales(deps: ResaleDeps, limit = 100) {
	return deps.db
		.select({ sale: stockSales, title: stockItems.title })
		.from(stockSales)
		.innerJoin(stockItems, eq(stockItems.id, stockSales.itemId))
		.orderBy(desc(stockSales.soldAt), desc(stockSales.id))
		.limit(limit);
}

export const returnsOf = (deps: ResaleDeps, sale_ids: readonly string[]) =>
	sale_ids.length === 0
		? Promise.resolve([])
		: deps.db
				.select()
				.from(stockReturns)
				.where(inArray(stockReturns.saleId, [...sale_ids]));
