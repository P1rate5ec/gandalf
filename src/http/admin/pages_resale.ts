import { listBuyLeads, listLimits } from "../../services/resale/buying.js";
import type { ResaleDeps } from "../../services/resale/common.js";
import {
	conversationRecord,
	listConversations,
} from "../../services/resale/conversations.js";
import { resaleDesk } from "../../services/resale/desk.js";
import {
	itemListings,
	listingChannels,
} from "../../services/resale/listings.js";
import { openRequests } from "../../services/resale/requests.js";
import { listSales, returnsOf } from "../../services/resale/sales.js";
import { listStock, stockRecord } from "../../services/resale/stock.js";
import type { Formatter } from "./format.js";
import type { SafeHtml } from "./html.js";
import { resaleDeskPage, stockItemPage, stockPage } from "./view_resale.js";
import {
	buyingPage,
	inquiriesPage,
	inquiryPage,
	salesPage,
} from "./view_resale_trade.js";

/* Which data feeds which resale page (the routes and the static preview both render here). */

export interface ResalePageContext {
	readonly services: ResaleDeps;
	readonly fmt: Formatter;
}

export const renderResaleDesk = async (
	ctx: ResalePageContext,
	currency: string | null = null,
): Promise<SafeHtml> =>
	resaleDeskPage(await resaleDesk(ctx.services, { currency }), ctx.fmt);

export const renderStock = async (ctx: ResalePageContext): Promise<SafeHtml> =>
	stockPage(await listStock(ctx.services), ctx.fmt);

/** undefined when there is no such item (the route answers 404). */
export async function renderStockItem(
	ctx: ResalePageContext,
	id: string,
): Promise<SafeHtml | undefined> {
	const record = await stockRecord(ctx.services, id);
	if (record === undefined) return undefined;
	return stockItemPage(
		record,
		await itemListings(ctx.services, id),
		{
			channels: listingChannels(ctx.services),
			photos: ctx.services.photos !== undefined,
			describer: ctx.services.describer !== undefined,
		},
		ctx.fmt,
	);
}

export const renderInquiries = async (
	ctx: ResalePageContext,
): Promise<SafeHtml> =>
	inquiriesPage(
		await listConversations(ctx.services),
		await openRequests(ctx.services),
		ctx.fmt,
	);

export async function renderInquiry(
	ctx: ResalePageContext,
	id: string,
): Promise<SafeHtml | undefined> {
	const record = await conversationRecord(ctx.services, id);
	return record === undefined ? undefined : inquiryPage(record, ctx.fmt);
}

export const renderBuying = async (ctx: ResalePageContext): Promise<SafeHtml> =>
	buyingPage(
		await listBuyLeads(ctx.services),
		await listLimits(ctx.services),
		ctx.fmt,
	);

export async function renderSales(ctx: ResalePageContext): Promise<SafeHtml> {
	const sales = await listSales(ctx.services);
	return salesPage(
		sales,
		await returnsOf(
			ctx.services,
			sales.map(({ sale }) => sale.id),
		),
		ctx.fmt,
	);
}
