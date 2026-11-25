import { z } from "zod";
import { listBuyLeads, listLimits } from "../../services/resale/buying.js";
import {
	conversationRecord,
	listConversations,
} from "../../services/resale/conversations.js";
import {
	itemListings,
	listingChannels,
} from "../../services/resale/listings.js";
import { openRequests } from "../../services/resale/requests.js";
import { listSales } from "../../services/resale/sales.js";
import { listStock, stockRecord } from "../../services/resale/stock.js";
import { outside } from "./crm_tools.js";
import { deskOf, idOrNone } from "./resale_common.js";
import {
	defineOwnerTool,
	type OwnerToolResult,
	type UntrustedText,
} from "./types.js";

const ok = (
	data: Record<string, unknown>,
	untrusted: UntrustedText[][] = [],
): OwnerToolResult => ({ status: "ok", data, untrusted: untrusted.flat() });
const NOT_FOUND: OwnerToolResult = { status: "refused", code: "not_found" };
const LIMIT = 40;

type Deps = ReturnType<typeof deskOf>;

async function stock(deps: Deps): Promise<OwnerToolResult> {
	const rows = await listStock(deps, LIMIT);
	return ok(
		{
			items: rows.map(({ item, product }) => ({
				item_id: item.id,
				sku: product?.sku ?? null,
				state: item.state,
				on_hand: item.quantityOnHand,
				held: item.quantityHeld,
				price_minor: product?.listPriceCents ?? null,
				currency: product?.currency ?? item.currency,
			})),
		},
		rows.map(({ item }) =>
			outside("stock_items", item.id, {
				title: item.title,
				owner_words: item.ownerWords,
			}),
		),
	);
}

async function oneItem(deps: Deps, id: string): Promise<OwnerToolResult> {
	const record = await stockRecord(deps, id);
	if (record === undefined) return NOT_FOUND;
	const { item, product } = record;
	const listings = await itemListings(deps, id);
	return ok(
		{
			item_id: item.id,
			sku: product?.sku ?? null,
			state: item.state,
			on_hand: item.quantityOnHand,
			held: item.quantityHeld,
			returned: item.quantityReturned,
			sold: item.quantitySold,
			unit_cost_minor: item.unitCostMinor,
			price_minor: product?.listPriceCents ?? null,
			currency: product?.currency ?? item.currency,
			photos: record.photos.length,
			movements: record.movements.slice(0, 20).map((m) => ({
				kind: m.kind,
				on_hand: m.onHandDelta,
				held: m.heldDelta,
				at: m.at.toISOString(),
			})),
			listings: listings.slice(0, 20).map((l) => ({
				listing_id: l.id,
				channel: l.channel,
				status: l.status,
				stale: l.stale,
			})),
			channels: listingChannels(deps),
		},
		[
			outside("stock_items", item.id, {
				title: item.title,
				category: item.category,
				condition: item.condition,
				measurements: item.measurements,
				location: item.location,
				provenance: item.provenance,
				owner_words: item.ownerWords,
				proposal: item.proposal === null ? null : JSON.stringify(item.proposal),
			}),
		],
	);
}

async function requests(deps: Deps): Promise<OwnerToolResult> {
	const rows = await openRequests(deps, LIMIT);
	return ok(
		{
			requests: rows.map(({ request, product, hold_ends }) => ({
				product_request_id: request.id,
				sku: product.sku,
				kind: request.kind,
				status: request.status,
				quantity: request.quantity,
				unit_price_minor: request.unitPriceCents,
				currency: request.currency,
				contact_id: request.contactId,
				hold_ends: hold_ends?.toISOString() ?? null,
			})),
		},
		rows.map(({ request, product }) =>
			outside("products.name", request.id, { product: product.name }),
		),
	);
}

async function conversations(deps: Deps): Promise<OwnerToolResult> {
	const rows = await listConversations(deps, LIMIT);
	return ok(
		{
			conversations: rows.map(({ conversation, product }) => ({
				conversation_id: conversation.id,
				sku: product.sku,
				channel: conversation.channel,
				status: conversation.status,
				contact_id: conversation.contactId,
			})),
		},
		rows.map(({ conversation, product }) =>
			outside("products.name", conversation.id, { product: product.name }),
		),
	);
}

async function oneConversation(
	deps: Deps,
	id: string,
): Promise<OwnerToolResult> {
	const record = await conversationRecord(deps, id);
	if (record === undefined) return NOT_FOUND;
	return ok(
		{
			conversation_id: id,
			sku: record.product.sku,
			status: record.conversation.status,
			contact_id: record.conversation.contactId,
			/* What was decided; never how far an offer was from the minimum. */
			offers: record.offers.slice(-20).map((o) => ({
				offered_unit_minor: o.offeredUnitMinor,
				quantity: o.quantity,
				currency: o.currency,
				decision: o.decision,
			})),
		},
		record.messages
			.slice(-30)
			.map((m) => outside("resale_messages", m.id, { [m.direction]: m.body })),
	);
}

async function buyLeads(deps: Deps): Promise<OwnerToolResult> {
	const rows = await listBuyLeads(deps, LIMIT);
	return ok(
		{
			buy_leads: rows.map(({ lead }) => ({
				buy_lead_id: lead.id,
				source: lead.source,
				status: lead.status,
				quantity: lead.quantity,
				asking_unit_minor: lead.askingUnitMinor,
				currency: lead.currency,
				contact_id: lead.contactId,
			})),
		},
		rows.map(({ lead, caller_words }) =>
			outside("buy_leads", lead.id, {
				description: lead.description,
				category: lead.category,
				caller_words,
				counter_draft: lead.counterDraft,
			}),
		),
	);
}

async function sales(deps: Deps): Promise<OwnerToolResult> {
	const rows = await listSales(deps, LIMIT);
	return ok(
		{
			sales: rows.map(({ sale }) => ({
				sale_id: sale.id,
				item_id: sale.itemId,
				quantity: sale.quantity,
				unit_price_minor: sale.unitPriceMinor,
				total_minor: sale.totalMinor,
				currency: sale.currency,
				payment_method: sale.paymentMethod,
				sold_at: sale.soldAt.toISOString(),
			})),
		},
		rows.map(({ sale, title }) =>
			outside("stock_items.title", sale.id, { title }),
		),
	);
}

async function limits(deps: Deps): Promise<OwnerToolResult> {
	const rows = await listLimits(deps);
	return ok({
		/* Versions only: the owner's maximum is not for a conversation. */
		versions: rows.map((row) => ({ version: row.version, status: row.status })),
	});
}

export const resaleFind = defineOwnerTool({
	name: "resale_find",
	scope: "owner",
	description:
		'Read the resale records. what item or conversation needs its id; for the lists id is "".',
	args: z.strictObject({
		what: z.enum([
			"stock",
			"item",
			"requests",
			"conversations",
			"conversation",
			"buy_leads",
			"buying_limits",
			"sales",
		]),
		id: idOrNone,
	}),
	effects: () => ["read"],
	summary: (a) => `read resale ${a.what.replaceAll("_", " ")}`,
	execute(ctx, a) {
		const deps = deskOf(ctx);
		switch (a.what) {
			case "stock":
				return stock(deps);
			case "item":
				return oneItem(deps, a.id);
			case "requests":
				return requests(deps);
			case "conversations":
				return conversations(deps);
			case "conversation":
				return oneConversation(deps, a.id);
			case "buy_leads":
				return buyLeads(deps);
			case "buying_limits":
				return limits(deps);
			case "sales":
				return sales(deps);
		}
	},
});
