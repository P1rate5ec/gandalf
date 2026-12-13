import { and, asc, desc, eq, inArray, lte } from "drizzle-orm";
import {
	buyLeads,
	productHolds,
	productRequests,
	products,
	resaleConversations,
	resaleOfferEvents,
	stockItems,
	stockReturns,
	stockSales,
} from "../../db/schema.js";
import { localDate } from "../../domain/automations/run/local_days.js";
import { type MonthMoney, monthMoney } from "../../domain/pricing/index.js";
import type { ProductRequestStatus } from "../../domain/shared/enums.js";
import type { ServiceDeps } from "../deps.js";
import type { ResaleDeps } from "./common.js";
import { staleListings } from "./listings.js";

/*
 * The desk: what waits for the owner, and what his sales left him. It reads only; amounts are
 * of one currency at a time. How long is too long on the shelf is his setting, or not known.
 */

const DAY_MS = 86_400_000;
/** A hold is listed when it ends within this many days, or has ended. */
export const HOLD_NOTICE_DAYS = 3;
const MAX_ROWS = 200;
/** The most requests that are listed, the oldest. */
export const MAX_REQUESTS = MAX_ROWS;

export interface Desk {
	readonly currency: string | null;
	/** Every currency sales are recorded in. */
	readonly currencies: readonly string[];
	readonly items: Readonly<Record<string, number>>;
	/** Null: `resale.aged_days` is not configured. */
	readonly aged:
		| readonly {
				item_id: string;
				title: string | null;
				for_sale: number;
				days: number;
		  }[]
		| null;
	readonly holds: readonly {
		product_request_id: string;
		product: string;
		quantity: number;
		ends_at: Date;
		ended: boolean;
	}[];
	readonly requests_waiting: readonly {
		product_request_id: string;
		product: string;
		quantity: number;
		kind: string;
		unit_price_minor: number | null;
		currency: string | null;
	}[];
	/** Open conversations whose last offer code did not answer with a price. */
	readonly offers_waiting: readonly {
		conversation_id: string;
		product: string;
		decision: string;
	}[];
	readonly buy_leads_open: number;
	readonly stale_listings: number;
	readonly months: readonly MonthMoney[];
}

export async function resaleDesk(
	deps: ResaleDeps,
	input: { currency: string | null } = { currency: null },
): Promise<Desk> {
	const now = deps.clock.now();
	const items = await deps.db.select().from(stockItems).limit(5000);
	const counts: Record<string, number> = {};
	for (const item of items) counts[item.state] = (counts[item.state] ?? 0) + 1;
	const aged_days = deps.config.resale.aged_days;
	const age = (since: Date) =>
		Math.floor((now.getTime() - since.getTime()) / DAY_MS);
	const sold = await deps.db
		.selectDistinct({ currency: stockSales.currency })
		.from(stockSales)
		.orderBy(asc(stockSales.currency));
	const currencies = sold.map((row) => row.currency);
	const configured = deps.config.locale.currency ?? null;
	const currency =
		input.currency ??
		(configured !== null &&
		(currencies.length === 0 || currencies.includes(configured))
			? configured
			: (currencies[0] ?? configured));
	return {
		currency,
		currencies,
		items: counts,
		aged:
			aged_days === undefined
				? null
				: items
						.flatMap((item) => {
							const for_sale = item.quantityOnHand - item.quantityHeld;
							return item.confirmedAt !== null &&
								item.availableSince !== null &&
								for_sale > 0 &&
								age(item.availableSince) >= aged_days
								? [
										{
											item_id: item.id,
											title: item.title,
											for_sale,
											days: age(item.availableSince),
										},
									]
								: [];
						})
						.sort((a, b) => b.days - a.days)
						.slice(0, MAX_ROWS),
		holds: await holds(deps, now),
		requests_waiting: (await requestsWaiting(deps)).map(
			({ created_at: _asked, ...row }) => row,
		),
		offers_waiting: await offers(deps),
		buy_leads_open: await deps.db.$count(buyLeads, eq(buyLeads.status, "open")),
		stale_listings: (await staleListings(deps)).length,
		months: currency === null ? [] : await months(deps, currency),
	};
}

async function holds(deps: ResaleDeps, now: Date): Promise<Desk["holds"]> {
	const rows = await deps.db
		.select({
			request: productRequests,
			product: products.name,
			ends_at: productHolds.expiresAt,
		})
		.from(productHolds)
		.innerJoin(
			productRequests,
			eq(productRequests.id, productHolds.productRequestId),
		)
		.innerJoin(products, eq(products.id, productRequests.productId))
		.where(
			and(
				eq(productRequests.status, "approved"),
				lte(
					productHolds.expiresAt,
					new Date(now.getTime() + HOLD_NOTICE_DAYS * DAY_MS),
				),
			),
		)
		.orderBy(asc(productHolds.expiresAt))
		.limit(MAX_ROWS);
	return rows.map((row) => ({
		product_request_id: row.request.id,
		product: row.product,
		quantity: row.request.quantity,
		ends_at: row.ends_at,
		ended: row.ends_at.getTime() < now.getTime(),
	}));
}

/** The buyers' requests that wait for the owner, oldest first. */
export async function requestsWaiting(
	deps: ServiceDeps,
): Promise<(Desk["requests_waiting"][number] & { created_at: Date })[]> {
	const rows = await deps.db
		.select({ request: productRequests, product: products.name })
		.from(productRequests)
		.innerJoin(products, eq(products.id, productRequests.productId))
		.where(eq(productRequests.status, "pending_owner_approval"))
		.orderBy(asc(productRequests.createdAt))
		.limit(MAX_REQUESTS);
	return rows.map(({ request, product }) => ({
		product_request_id: request.id,
		product,
		quantity: request.quantity,
		kind: request.kind,
		unit_price_minor: request.unitPriceCents,
		currency: request.currency,
		created_at: request.createdAt,
	}));
}

/**
 * Buyers' requests in the given statuses, oldest first, each with its status and, for a hold,
 * when the hold ends. For the owner's phone, which lists approved holds to cancel them.
 */
export async function requestsWithStatus(
	deps: ServiceDeps,
	statuses: readonly ProductRequestStatus[],
): Promise<
	(Desk["requests_waiting"][number] & {
		status: ProductRequestStatus;
		hold_ends: Date | null;
		created_at: Date;
	})[]
> {
	if (statuses.length === 0) return [];
	const rows = await deps.db
		.select({
			request: productRequests,
			product: products.name,
			hold_ends: productHolds.expiresAt,
		})
		.from(productRequests)
		.innerJoin(products, eq(products.id, productRequests.productId))
		.leftJoin(
			productHolds,
			eq(productHolds.productRequestId, productRequests.id),
		)
		.where(inArray(productRequests.status, [...statuses]))
		.orderBy(asc(productRequests.createdAt), asc(productRequests.id))
		.limit(MAX_REQUESTS);
	return rows.map(({ request, product, hold_ends }) => ({
		product_request_id: request.id,
		product,
		quantity: request.quantity,
		kind: request.kind,
		unit_price_minor: request.unitPriceCents,
		currency: request.currency,
		status: request.status,
		hold_ends,
		created_at: request.createdAt,
	}));
}

async function offers(deps: ResaleDeps): Promise<Desk["offers_waiting"]> {
	const rows = await deps.db
		.select({
			conversation_id: resaleOfferEvents.conversationId,
			product: products.name,
			decision: resaleOfferEvents.decision,
		})
		.from(resaleOfferEvents)
		.innerJoin(
			resaleConversations,
			eq(resaleConversations.id, resaleOfferEvents.conversationId),
		)
		.innerJoin(products, eq(products.id, resaleOfferEvents.productId))
		.where(eq(resaleConversations.status, "open"))
		.orderBy(desc(resaleOfferEvents.at), desc(resaleOfferEvents.id))
		.limit(2000);
	const last = new Map<string, (typeof rows)[number]>();
	for (const row of rows)
		if (!last.has(row.conversation_id)) last.set(row.conversation_id, row);
	return [...last.values()]
		.filter((row) => row.decision !== "accept" && row.decision !== "counter")
		.slice(0, MAX_ROWS);
}

async function months(
	deps: ResaleDeps,
	currency: string,
): Promise<readonly MonthMoney[]> {
	const zone = deps.config.locale.timezone ?? "UTC";
	const monthOf = (at: Date): string => {
		const day = localDate(at.getTime(), zone);
		return day === undefined
			? at.toISOString().slice(0, 7)
			: `${day.y}-${String(day.m).padStart(2, "0")}`;
	};
	const sales = await deps.db
		.select()
		.from(stockSales)
		.where(eq(stockSales.currency, currency))
		.orderBy(desc(stockSales.soldAt))
		.limit(5000);
	const returns =
		sales.length === 0
			? []
			: await deps.db
					.select()
					.from(stockReturns)
					.where(
						and(
							eq(stockReturns.currency, currency),
							inArray(
								stockReturns.saleId,
								sales.map((sale) => sale.id),
							),
						),
					);
	return monthMoney(
		sales.map((sale) => ({
			month: monthOf(sale.soldAt),
			net_minor: sale.netMinor,
			cost_minor: sale.costMinor,
		})),
		returns.map((row) => ({
			month: monthOf(row.at),
			refund_minor: row.refundMinor,
		})),
	);
}
