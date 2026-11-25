import { z } from "zod";
import * as facts from "../../services/owner/approval_facts.js";
import {
	activateLimits,
	addBuyLead,
	declineBuyLead,
	draftLimits,
	judgeBuyLead,
	limitLines,
	limitsFacts,
	recordPurchase,
	updateBuyLead,
} from "../../services/resale/buying.js";
import {
	BUYER_CHANNELS,
	type InquiryOutcome,
	proposeAgreement,
	recordInquiry,
} from "../../services/resale/conversations.js";
import {
	bookHandover,
	cancelRequest,
	decideRequest,
} from "../../services/resale/requests.js";
import {
	PAYMENT_METHODS,
	RETURN_REASONS,
	recordReturn,
	recordSale,
	type SaleOutcome,
} from "../../services/resale/sales.js";
import { about, aboutEach } from "./about.js";
import { originOf, ownerWords } from "./office_common.js";
import {
	amount,
	answer,
	count,
	currency,
	deskOf,
	factList,
	factProblem,
	id,
	idOrNone,
	money,
	numberFact,
	orNull,
	textFact,
	textOrNone,
} from "./resale_common.js";
import { CHANGED, outside } from "./results.js";
import {
	type AnyOwnerTool,
	type ApprovalRecord,
	defineOwnerTool,
	type OwnerToolContext,
	type Recorded,
} from "./types.js";

const instant = z.iso.datetime({ offset: true });
const instantOrNone = z
	.string()
	.max(40)
	.refine((text) => text === "" || instant.safeParse(text).success, {
		message: 'an ISO 8601 time, or ""',
	});

const inquiry = defineOwnerTool({
	name: "inquiry_record",
	scope: "owner",
	description:
		'Take in what a buyer wrote, word for word, about one sku. If they offer a price, give the amount as they wrote it (offer_minor 0: no offer); code judges it and writes the reply as a draft. conversation_id, from and contact_id may be "". Never invent an offer.',
	args: z.strictObject({
		conversation_id: idOrNone,
		sku: z.string().min(1).max(64),
		channel: z.enum(BUYER_CHANNELS),
		from: textOrNone(254),
		contact_id: idOrNone,
		text: z.string().min(1).max(4000),
		offer_minor: amount,
		offer_for: z.enum(["each", "total"]),
		quantity: count,
		claimed_conditions: z.array(z.string().max(60)).max(5),
		bundle_skus: z.array(z.string().max(64)).max(5),
	}),
	effects: () => ["draft"],
	summary: () => "record a buyer's message",
	execute: (ctx, a) =>
		answer(
			recordInquiry(deskOf(ctx), {
				conversation_id: orNull(a.conversation_id),
				sku: a.sku,
				channel: a.channel,
				from: orNull(a.from),
				contact_id: orNull(a.contact_id),
				text: a.text,
				offer:
					a.offer_minor === 0
						? null
						: {
								amount_minor: a.offer_minor,
								for: a.offer_for,
								quantity: a.quantity,
								claimed_conditions: a.claimed_conditions,
								bundle_skus: a.bundle_skus,
							},
			}),
			(v: InquiryOutcome) =>
				outside("resale.reply_draft", v.conversation_id, { reply: v.reply }),
			({ reply: _reply, ...rest }: InquiryOutcome) => rest,
		),
});

const agreement = defineOwnerTool({
	name: "agreement_propose",
	scope: "owner",
	description:
		"Write down the price of one the owner wants to agree with a buyer, as he said it: never a price of yours or the buyer's. A proposal: request_step approves it.",
	args: z.strictObject({
		conversation_id: id,
		quantity: count,
		unit_price_minor: amount,
		currency,
		owner_words: ownerWords,
	}),
	effects: () => ["draft"],
	summary: (a) =>
		`propose ${a.quantity} at ${money(a.unit_price_minor, a.currency)} each`,
	execute: (ctx, { owner_words, ...a }) =>
		answer(
			proposeAgreement(deskOf(ctx), a, {
				origin: originOf(ctx),
				words: owner_words,
			}),
		),
});

const seenIn = (record: ApprovalRecord | undefined) =>
	record === undefined
		? {}
		: {
				seen: {
					quantity: record.quantity as number,
					unit_price_minor: (record.unit_price_minor ?? null) as number | null,
					currency: (record.currency ?? null) as string | null,
				},
			};

const requestStep = defineOwnerTool({
	name: "request_step",
	scope: "owner",
	description:
		'Approve a hold, order or agreement (hold_until: until when its units are kept), reject it, or cancel an approved one. hold_until "" unless approving. The owner is asked.',
	args: z.strictObject({
		product_request_id: id,
		step: z.enum(["approve", "reject", "cancel"]),
		hold_until: instantOrNone,
	}),
	effects: () => ["crm_record"],
	summary: (a, r) =>
		`${a.step} ${r === undefined ? "a buyer's request" : `${r.recipient_name}'s ${String(r.request_kind).replaceAll("_", " ")}: ${r.quantity} of ${r.product}, ${r.price}`}${a.step === "approve" ? `, held until ${a.hold_until}` : ""}`,
	refuse: (a) =>
		a.step === "approve" && a.hold_until === "" ? "no_hold_end" : undefined,
	record: about("product_request_id", facts.requestFacts),
	execute: (ctx, a, record) =>
		answer(
			a.step === "cancel"
				? cancelRequest(deskOf(ctx), {
						product_request_id: a.product_request_id,
						...seenIn(record),
					})
				: decideRequest(deskOf(ctx), {
						product_request_id: a.product_request_id,
						...seenIn(record),
						approve: a.step === "approve",
						hold_until: a.hold_until === "" ? null : new Date(a.hold_until),
					}),
		),
});

const handover = defineOwnerTool({
	name: "handover_book",
	scope: "owner",
	description:
		"Book the pickup or delivery of an approved request, under the business's slot rules. The owner is asked.",
	args: z.strictObject({
		product_request_id: id,
		kind: z.enum(["pickup", "delivery"]),
		starts_at: instant,
	}),
	effects: () => ["crm_record"],
	summary: (a) => `book a ${a.kind} at ${a.starts_at}`,
	record: about("product_request_id", facts.requestLine),
	execute: (ctx, a) =>
		answer(
			bookHandover(deskOf(ctx), { ...a, starts_at: new Date(a.starts_at) }),
		),
});

const buyLead = defineOwnerTool({
	name: "buy_lead",
	scope: "owner",
	description:
		'Goods offered to the business: add a lead (buy_lead_id ""), or fill in what the owner learned about one.',
	args: z.strictObject({
		buy_lead_id: idOrNone,
		contact_id: idOrNone,
		currency,
		facts: factList([
			"description",
			"category",
			"quantity",
			"asking_unit_minor",
		]),
	}),
	effects: () => ["draft"],
	summary: () => "note goods offered to the business",
	refuse: (a) => factProblem(a.facts),
	execute(ctx, a) {
		const facts = {
			description: textFact(a.facts, "description") ?? null,
			category: textFact(a.facts, "category") ?? null,
			quantity: numberFact(a.facts, "quantity") ?? null,
			asking_unit_minor: numberFact(a.facts, "asking_unit_minor") ?? null,
			currency: a.currency,
		};
		return answer(
			a.buy_lead_id === ""
				? addBuyLead(deskOf(ctx), {
						...facts,
						contact_id: orNull(a.contact_id),
					})
				: updateBuyLead(deskOf(ctx), { ...facts, buy_lead_id: a.buy_lead_id }),
		);
	},
});

const buyLeadStep = defineOwnerTool({
	name: "buy_lead_step",
	scope: "owner",
	description:
		"judge: compare the asking price with the owner's active buying limits and draft a counter-offer for him. decline: close the lead (he is asked).",
	args: z.strictObject({
		buy_lead_id: id,
		step: z.enum(["judge", "decline"]),
	}),
	effects: (a) => (a.step === "judge" ? ["draft"] : ["crm_record"]),
	summary: (a) => `${a.step} a buy lead`,
	record: about("buy_lead_id", facts.buyLeadFacts),
	execute: (ctx, a) =>
		answer(
			a.step === "judge"
				? judgeBuyLead(deskOf(ctx), a)
				: declineBuyLead(deskOf(ctx), a),
		),
});

/** The stored version, which is what counts; figures of the call's own have no say. */
async function limitsRecord(
	ctx: OwnerToolContext,
	a: {
		action: "draft" | "activate" | "off";
		version: number;
		currency: string;
		categories: readonly {
			category: string;
			maximum_unit_minor: number;
			opening_bps: number;
			maximum_quantity: number;
		}[];
	},
): Promise<Recorded> {
	const deps = deskOf(ctx);
	if (a.action === "off") {
		const now = await limitsFacts(deps, null);
		return { ok: true, record: { limits_now: now?.limits ?? [] } };
	}
	const stored = await limitsFacts(deps, a.version);
	if (stored === undefined)
		return { ok: false, result: { status: "refused", code: "not_found" } };
	if (
		a.categories.length > 0 &&
		limitLines(a.currency, a.categories).join("\n") !== stored.limits.join("\n")
	)
		return { ok: false, result: CHANGED };
	return { ok: true, record: stored };
}

const limits = defineOwnerTool({
	name: "buying_limits",
	scope: "owner",
	description:
		"The owner's buying limits. draft: a new version from his words (per category the most for one unit, where a counter opens in hundredths of a percent of it, and the largest count). activate or off: asks him. version 0 and no categories unless the action uses them.",
	args: z.strictObject({
		action: z.enum(["draft", "activate", "off"]),
		version: z.int().min(0).max(100_000),
		currency,
		categories: z
			.array(
				z.strictObject({
					category: z.string().min(1).max(60),
					maximum_unit_minor: amount,
					opening_bps: z.int().min(1).max(9999),
					maximum_quantity: count,
				}),
			)
			.max(50),
	}),
	effects: (a) => (a.action === "draft" ? ["draft"] : ["crm_record"]),
	summary: (a, r) =>
		a.action === "draft"
			? "draft buying limits"
			: a.action === "off"
				? "turn buying limits off"
				: `activate buying limits version ${a.version}${Array.isArray(r?.limits) ? `: ${r.limits.join("; ")}` : ""}`,
	record: limitsRecord,
	execute(ctx, a) {
		const deps = deskOf(ctx);
		if (a.action === "draft")
			return answer(
				draftLimits(deps, {
					currency: a.currency,
					categories: Object.fromEntries(
						a.categories.map(({ category, ...rule }) => [category, rule]),
					),
				}),
			);
		return answer(activateLimits(deps, a.action === "off" ? null : a.version));
	},
});

const purchase = defineOwnerTool({
	name: "purchase_record",
	scope: "owner",
	description:
		'Record what the owner bought and paid per unit; it becomes a proposed item at that cost. buy_lead_id and owner_words may be "" (one of them is needed). The owner is asked.',
	args: z.strictObject({
		buy_lead_id: idOrNone,
		owner_words: textOrNone(2000),
		quantity: count,
		unit_cost_minor: amount,
		currency,
		provenance: textOrNone(300),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`record a purchase: ${a.quantity} at ${money(a.unit_cost_minor, a.currency)} each`,
	record: (ctx, a) => aboutEach(ctx, [[a.buy_lead_id, facts.buyLeadFacts]]),
	execute: (ctx, a) =>
		answer(
			recordPurchase(deskOf(ctx), {
				buy_lead_id: orNull(a.buy_lead_id),
				owner_words: orNull(a.owner_words),
				quantity: a.quantity,
				unit_cost_minor: a.unit_cost_minor,
				currency: a.currency,
				provenance: orNull(a.provenance),
			}),
		),
});

const sale = defineOwnerTool({
	name: "sale_record",
	scope: "owner",
	description:
		'Record a sale the owner made: the units leave stock and the receipt is drafted (receipt true, and the buyer has an address). product_request_id, contact_id and sold_at may be "". Never take a card number. The owner is asked.',
	args: z.strictObject({
		item_id: id,
		product_request_id: idOrNone,
		contact_id: idOrNone,
		quantity: count,
		unit_price_minor: amount,
		currency,
		payment_method: z.enum(PAYMENT_METHODS),
		sold_at: instantOrNone,
		receipt: z.boolean(),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`record a sale: ${a.quantity} at ${money(a.unit_price_minor, a.currency)} each, ${a.payment_method.replaceAll("_", " ")}`,
	record: (ctx, a) =>
		aboutEach(ctx, [
			[a.item_id, facts.itemFacts],
			[a.product_request_id, facts.requestLine],
			[a.contact_id, facts.contactFacts],
		]),
	execute: (ctx, a) =>
		answer(
			recordSale(deskOf(ctx), {
				...a,
				product_request_id: orNull(a.product_request_id),
				contact_id: orNull(a.contact_id),
				sold_at: a.sold_at === "" ? null : new Date(a.sold_at),
			}),
			(v: SaleOutcome) =>
				outside("resale.receipt", v.sale_id, { receipt: v.receipt_text }),
			({ receipt_text: _text, ...rest }: SaleOutcome) => rest,
		),
});

const giveBack = defineOwnerTool({
	name: "return_record",
	scope: "owner",
	description:
		"Record units that came back and what the owner gave back for them. They stay off sale until stock_change. The owner is asked.",
	args: z.strictObject({
		sale_id: id,
		quantity: count,
		refund_minor: amount,
		currency,
		reason: z.enum(RETURN_REASONS),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`record a return: ${a.quantity}, ${money(a.refund_minor, a.currency)} given back`,
	record: about("sale_id", facts.saleFacts),
	execute: (ctx, a) => answer(recordReturn(deskOf(ctx), a)),
});

export const RESALE_TRADE_TOOLS: readonly AnyOwnerTool[] = [
	inquiry,
	agreement,
	requestStep,
	handover,
	buyLead,
	buyLeadStep,
	limits,
	purchase,
	sale,
	giveBack,
];
