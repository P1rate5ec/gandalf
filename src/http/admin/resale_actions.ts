import { z } from "zod";
import * as buying from "../../services/resale/buying.js";
import type { ResaleDeps, ResaleError } from "../../services/resale/common.js";
import * as conversations from "../../services/resale/conversations.js";
import * as intake from "../../services/resale/intake.js";
import * as listings from "../../services/resale/listings.js";
import * as requests from "../../services/resale/requests.js";
import * as sales from "../../services/resale/sales.js";
import * as stock from "../../services/resale/stock.js";

/*
 * The owner's actions on the resale pages, by name: which fields a form sends, which service
 * answers and where he lands. The services validate again and decide.
 */

type Answer = { ok: true; value: unknown } | { ok: false; error: ResaleError };

export interface ResaleAction {
	run(
		deps: ResaleDeps,
		fields: unknown,
	): Promise<{ answer: Answer; back: string }> | undefined;
}

function action<S extends z.ZodType>(
	schema: S,
	run: (deps: ResaleDeps, input: z.output<S>) => Promise<Answer>,
	back: string | ((input: z.output<S>, value: unknown) => string),
): ResaleAction {
	return {
		run(deps, fields) {
			const parsed = schema.safeParse(fields ?? {});
			if (!parsed.success) return undefined;
			return run(deps, parsed.data).then((answer) => ({
				answer,
				back:
					typeof back === "string"
						? back
						: back(parsed.data, answer.ok ? answer.value : undefined),
			}));
		},
	};
}

const line = z.string().trim().max(300);
const maybe = line.optional().transform((v) => (v ? v : null));
const long = z.string().trim().min(1).max(4000);
const maybeLong = z
	.string()
	.trim()
	.max(20_000)
	.optional()
	.transform((v) => (v ? v : null));
const id = z.string().trim().min(1).max(36);
const whole = z
	.string()
	.trim()
	.regex(/^\d{1,9}$/)
	.transform(Number);
const maybeWhole = z
	.union([z.literal("").transform(() => null), whole])
	.optional()
	.transform((v) => v ?? null);
const instant = z.iso
	.datetime({ offset: true })
	.transform((value) => new Date(value));
const maybeInstant = z
	.union([z.literal("").transform(() => null), instant])
	.optional()
	.transform((v) => v ?? null);
const oneOf = <const T extends readonly [string, ...string[]]>(values: T) =>
	z.string().trim().pipe(z.enum(values));

const itemPage = (input: { item_id: string }) =>
	`/resale/stock/${encodeURIComponent(input.item_id)}`;
const item = z.strictObject({ item_id: id });
const listing = z.strictObject({ listing_id: id, item_id: id });
const conversationPage = (conversation_id: unknown) =>
	`/resale/inquiries/${encodeURIComponent(String(conversation_id))}`;
const request = { product_request_id: id };

export const RESALE_ACTIONS: ReadonlyMap<string, ResaleAction> = new Map([
	[
		"intake",
		action(
			z.strictObject({ owner_words: long }),
			intake.proposeItem,
			(_input, value) =>
				itemPage({
					item_id: String((value as { item_id?: string })?.item_id ?? ""),
				}),
		),
	],
	[
		"describe",
		action(
			item,
			(deps, input) =>
				intake.describeItem(deps, input, AbortSignal.timeout(60_000)),
			itemPage,
		),
	],
	["discard", action(item, intake.discardProposal, "/resale/stock")],
	[
		"confirm",
		action(
			z.strictObject({
				item_id: id,
				sku: maybe,
				title: line.min(1),
				category: maybe,
				condition: maybe,
				measurements: maybe,
				quantity: maybeWhole,
				location: maybe,
				unit_cost_minor: maybeWhole,
				list_price_minor: maybeWhole,
				currency: maybe,
				provenance: maybe,
			}),
			stock.confirmItem,
			itemPage,
		),
	],
	[
		"adopt",
		action(
			z.strictObject({
				sku: line.min(1),
				quantity: whole,
				location: maybe,
				unit_cost_minor: maybeWhole,
			}),
			stock.adoptProduct,
			"/resale/stock",
		),
	],
	[
		"change",
		action(
			z.strictObject({
				item_id: id,
				change: oneOf(["write_off", "restock", "count"]),
				quantity: whole,
			}),
			stock.changeStock,
			itemPage,
		),
	],
	[
		"facts",
		action(
			z.strictObject({
				item_id: id,
				title: maybe,
				category: maybe,
				condition: maybe,
				measurements: maybe,
				location: maybe,
				provenance: maybe,
				unit_cost_minor: maybeWhole,
				list_price_minor: maybeWhole,
			}),
			(deps, { item_id, ...facts }) =>
				stock.changeStock(deps, { item_id, change: "facts", facts }),
			itemPage,
		),
	],
	[
		"listing-draft",
		action(
			z.strictObject({
				item_id: id,
				channel: line.min(1),
				title: maybeLong,
				body: maybeLong,
			}),
			listings.draftListing,
			itemPage,
		),
	],
	["listing-approve", action(listing, listings.approveListing, itemPage)],
	["listing-published", action(listing, listings.recordPublished, itemPage)],
	["listing-withdraw", action(listing, listings.withdrawListing, itemPage)],
	["listing-export", action(listing, listings.exportListing, itemPage)],
	[
		"inquiry",
		action(
			z.strictObject({
				conversation_id: maybe,
				sku: line.min(1),
				channel: oneOf(conversations.BUYER_CHANNELS),
				from: maybe,
				contact_id: maybe,
				text: long,
				offer_minor: maybeWhole,
				offer_for: oneOf(["each", "total"]),
				quantity: whole,
			}),
			(deps, { offer_minor, offer_for, quantity, ...input }) =>
				conversations.recordInquiry(deps, {
					...input,
					offer:
						offer_minor === null || offer_minor === 0
							? null
							: {
									amount_minor: offer_minor,
									for: offer_for,
									quantity,
									claimed_conditions: [],
									bundle_skus: [],
								},
				}),
			(_input, value) =>
				conversationPage(
					(value as { conversation_id?: string })?.conversation_id,
				),
		),
	],
	[
		"conversation-close",
		action(
			z.strictObject({ conversation_id: id }),
			conversations.closeConversation,
			"/resale/inquiries",
		),
	],
	[
		"agreement",
		action(
			z.strictObject({
				conversation_id: id,
				quantity: whole,
				unit_price_minor: whole,
			}),
			(deps, input) =>
				conversations.proposeAgreement(deps, { ...input, currency: null }),
			"/resale/inquiries",
		),
	],
	[
		"request-approve",
		action(
			z.strictObject({ ...request, hold_until: instant }),
			(deps, input) =>
				requests.decideRequest(deps, { ...input, approve: true }),
			"/resale/inquiries",
		),
	],
	[
		"request-reject",
		action(
			z.strictObject(request),
			(deps, input) =>
				requests.decideRequest(deps, {
					...input,
					approve: false,
					hold_until: null,
				}),
			"/resale/inquiries",
		),
	],
	[
		"request-cancel",
		action(
			z.strictObject(request),
			requests.cancelRequest,
			"/resale/inquiries",
		),
	],
	[
		"release-lapsed",
		action(
			z.strictObject({}),
			async (deps) => ({
				ok: true as const,
				value: await requests.releaseLapsed(deps),
			}),
			"/resale",
		),
	],
	[
		"handover",
		action(
			z.strictObject({
				...request,
				kind: oneOf(["pickup", "delivery"]),
				starts_at: instant,
			}),
			requests.bookHandover,
			"/resale/inquiries",
		),
	],
	[
		"buy-lead",
		action(
			z.strictObject({
				description: long,
				category: maybe,
				quantity: maybeWhole,
				asking_unit_minor: maybeWhole,
			}),
			(deps, input) =>
				buying.addBuyLead(deps, { ...input, currency: null, contact_id: null }),
			"/resale/buying",
		),
	],
	[
		"buy-facts",
		action(
			z.strictObject({
				buy_lead_id: id,
				category: maybe,
				quantity: maybeWhole,
				asking_unit_minor: maybeWhole,
			}),
			(deps, input) =>
				buying.updateBuyLead(deps, {
					...input,
					description: null,
					currency: null,
				}),
			"/resale/buying",
		),
	],
	[
		"buy-judge",
		action(
			z.strictObject({ buy_lead_id: id }),
			buying.judgeBuyLead,
			"/resale/buying",
		),
	],
	[
		"buy-decline",
		action(
			z.strictObject({ buy_lead_id: id }),
			buying.declineBuyLead,
			"/resale/buying",
		),
	],
	[
		"limits-draft",
		action(
			z.strictObject({
				currency: line.min(1),
				category: line.min(1),
				maximum_unit_minor: whole,
				opening_bps: whole,
				maximum_quantity: whole,
			}),
			(deps, { currency, category, ...rule }) =>
				buying.draftLimits(deps, {
					currency,
					categories: { [category]: rule },
				}),
			"/resale/buying",
		),
	],
	[
		"limits-activate",
		action(
			z.strictObject({ version: whole }),
			(deps, input) => buying.activateLimits(deps, input.version),
			"/resale/buying",
		),
	],
	[
		"limits-off",
		action(
			z.strictObject({}),
			(deps) => buying.activateLimits(deps, null),
			"/resale/buying",
		),
	],
	[
		"purchase",
		action(
			z.strictObject({
				buy_lead_id: maybe,
				owner_words: maybe,
				quantity: whole,
				unit_cost_minor: whole,
				provenance: maybe,
			}),
			(deps, input) =>
				buying.recordPurchase(deps, { ...input, currency: null }),
			(_input, value) =>
				itemPage({
					item_id: String((value as { item_id?: string })?.item_id ?? ""),
				}),
		),
	],
	[
		"sale",
		action(
			z.strictObject({
				item_id: id,
				product_request_id: maybe,
				contact_id: maybe,
				quantity: whole,
				unit_price_minor: whole,
				payment_method: oneOf(sales.PAYMENT_METHODS),
				sold_at: maybeInstant,
			}),
			(deps, input) =>
				sales.recordSale(deps, { ...input, currency: null, receipt: true }),
			"/resale/sales",
		),
	],
	[
		"return",
		action(
			z.strictObject({
				sale_id: id,
				quantity: whole,
				refund_minor: whole,
				reason: oneOf(sales.RETURN_REASONS),
			}),
			(deps, input) => sales.recordReturn(deps, { ...input, currency: null }),
			"/resale/sales",
		),
	],
]);
