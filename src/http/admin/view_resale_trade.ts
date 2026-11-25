import { parseBuyingLimits } from "../../domain/pricing/buying.js";
import { marginOf } from "../../domain/pricing/index.js";
import type { listBuyLeads, listLimits } from "../../services/resale/buying.js";
import {
	BUYER_CHANNELS,
	type conversationRecord,
	type listConversations,
} from "../../services/resale/conversations.js";
import type { openRequests } from "../../services/resale/requests.js";
import {
	type listSales,
	RETURN_REASONS,
	type returnsOf,
} from "../../services/resale/sales.js";
import {
	block,
	col,
	label,
	pagehead,
	pill,
	said,
	stack,
	statusPill,
	table,
	text,
} from "./components.js";
import { type Formatter, maskEmail, maskPhone } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { percent } from "./view_office_common.js";
import {
	act,
	form,
	instantField,
	MINOR,
	RESALE_LEDE,
} from "./view_resale_common.js";

type Rows<F extends (...args: never[]) => Promise<unknown>> = Awaited<
	ReturnType<F>
>;

const masked = (address: string | null): string =>
	address === null
		? "-"
		: address.includes("@")
			? maskEmail(address)
			: maskPhone(address);

/** What the owner can answer to a request, each beside it. */
function answers(id: string, status: string): SafeHtml {
	const request = { product_request_id: id };
	return status === "pending_owner_approval"
		? html`${form("request-approve", "Approve and hold", [instantField("hold_until", "held until")], request)}${act("request-reject", "Reject", request)}`
		: html`${form(
				"handover",
				"Book it",
				[
					["kind", "pickup or delivery", undefined, ["pickup", "delivery"]],
					instantField("starts_at", "when"),
				],
				request,
			)}${act("request-cancel", "Cancel", request)}`;
}

function requestsBlock(
	rows: Rows<typeof openRequests>,
	fmt: Formatter,
): SafeHtml {
	return block(
		"Requests",
		html`${table(
			"Requests",
			[
				col("Product · Id", "wide"),
				col("Kind · State", "label"),
				col("Units", "num"),
				col("Price each", "num"),
				col("Hold ends", "time"),
				col("Answer", "wide"),
			],
			rows.map(({ request, product, hold_ends }) => ({
				cells: [
					stack(product.name, request.id),
					stack(label(request.kind), label(request.status)),
					request.quantity,
					fmt.money(request.unitPriceCents, request.currency),
					fmt.time(hold_ends),
					answers(request.id, request.status),
				],
			})),
			"No request is open.",
		)}`,
		"A yes takes the units off sale until the hold's end",
	);
}

const inquiryForm = (sku = "", conversation_id = ""): SafeHtml =>
	form(
		"inquiry",
		"Record what the buyer wrote",
		[
			["sku", "product code", sku],
			["channel", "how they wrote", "pasted", BUYER_CHANNELS],
			["from", "their number or email (optional)"],
			["contact_id", "contact id (optional)"],
			["text", "their words"],
			["offer_minor", `the amount they offer, ${MINOR} (optional)`],
			["offer_for", "the amount is for", "each", ["each", "total"]],
			["quantity", "how many", "1"],
		],
		conversation_id === "" ? {} : { conversation_id },
	);

export function inquiriesPage(
	conversations: Rows<typeof listConversations>,
	requests: Rows<typeof openRequests>,
	fmt: Formatter,
): SafeHtml {
	const body = html`${pagehead({
		title: "Inquiries",
		lede: RESALE_LEDE,
	})}${requestsBlock(requests, fmt)}${block(
		"Conversations",
		html`${table(
			"Conversations",
			[
				col("Last", "time"),
				col("Product", "wide"),
				col("From", "contact"),
				col("State", "status"),
				col("", "label"),
			],
			conversations.map(({ conversation, product }) => ({
				cells: [
					fmt.time(conversation.updatedAt),
					product.name,
					stack(masked(conversation.address), label(conversation.channel)),
					statusPill(conversation.status),
					html`<a href="/resale/inquiries/${conversation.id}">Open</a>`,
				],
			})),
			"Nobody has written yet.",
		)}${inquiryForm()}`,
	)}`;
	return page({
		title: "Inquiries",
		active: "/resale/inquiries",
		fmt,
		body,
	});
}

export function inquiryPage(
	record: NonNullable<Rows<typeof conversationRecord>>,
	fmt: Formatter,
): SafeHtml {
	const { conversation, product, messages, offers } = record;
	const body = html`${pagehead({
		title: product.name,
		tags: statusPill(conversation.status),
		lede:
			conversation.address === null
				? `${label(conversation.channel)}.`
				: `${label(conversation.channel)}, ${masked(conversation.address)}.`,
	})}${block(
		"Messages",
		table(
			"Messages",
			[col("When", "time"), col("Who", "label"), col("Words", "wide")],
			messages.map((m) => ({
				cells: [
					fmt.time(m.at),
					m.direction === "inbound"
						? "Buyer"
						: html`Reply ${pill("Draft", "flag")}`,
					said(m.body),
				],
			})),
		),
	)}${block(
		"Offers",
		table(
			"Offers",
			[
				col("When", "time"),
				col("Offered each", "num"),
				col("Units", "num"),
				col("Answered with", "label"),
				col("Below your minimum", "label"),
			],
			offers.map((o) => {
				const below = (o.result as { below_minimum?: boolean | null } | null)
					?.below_minimum;
				return {
					cells: [
						fmt.time(o.at),
						fmt.money(o.offeredUnitMinor, o.currency),
						o.quantity,
						label(o.decision),
						below === true ? "Yes" : below === false ? "No" : "Not known",
					],
				};
			}),
			"No offer was made.",
		),
		"For you only: no reply and no tool says which offers were below it",
	)}${
		conversation.status === "open"
			? block(
					"Go on",
					html`${inquiryForm(product.sku, conversation.id)}${form(
						"agreement",
						"Propose an agreement",
						[
							["quantity", "how many"],
							["unit_price_minor", `price of one, ${MINOR}`],
						],
						{ conversation_id: conversation.id },
					)}${act("conversation-close", "Close this conversation", { conversation_id: conversation.id })}`,
				)
			: ""
	}`;
	return page({
		title: product.name,
		active: "/resale/inquiries",
		fmt,
		body,
		detail: true,
	});
}

/** One category a line: what is paid at most, where a counter opens, how many. */
function buyingRules(raw: unknown, fmt: Formatter): SafeHtml | string {
	const parsed = parseBuyingLimits(raw);
	if (!parsed.ok) return "Cannot be read";
	const { currency, categories } = parsed.value;
	return html`${Object.entries(categories).map(
		([category, rule]) =>
			html`<span class="cell-main">${said(category)}: at most ${fmt.money(rule.maximum_unit_minor, currency)} for one, up to ${rule.maximum_quantity}; a counter opens at ${percent(rule.opening_bps)} of it</span>`,
	)}`;
}

export function buyingPage(
	leads: Rows<typeof listBuyLeads>,
	limits: Rows<typeof listLimits>,
	fmt: Formatter,
): SafeHtml {
	const active = limits.find((row) => row.status === "active");
	const body = html`${pagehead({
		title: "Buying",
		lede: "Goods people offer. An asking price is judged only under limits you activated; a counter-offer is a draft for you, and only you record a purchase.",
	})}${block(
		"Goods offered",
		html`${table(
			"Goods offered",
			[
				col("When", "time"),
				col("What · Id", "wide"),
				col("Category · Units", "label"),
				col("Asking each", "num"),
				col("Counter drafted", "wide"),
				col("State", "status"),
				col("", "status"),
			],
			leads.map(({ lead, caller_words }) => ({
				cells: [
					fmt.time(lead.createdAt),
					stack(said(lead.description ?? caller_words), lead.id),
					stack(said(lead.category), lead.quantity ?? "-"),
					fmt.money(lead.askingUnitMinor, lead.currency),
					said(lead.counterDraft),
					statusPill(lead.status),
					lead.status === "open"
						? html`${act("buy-judge", "Judge", { buy_lead_id: lead.id })}${act("buy-decline", "Decline", { buy_lead_id: lead.id })}`
						: "-",
				],
			})),
			"Nothing has been offered.",
		)}${form("buy-lead", "Add goods offered to you", [
			["description", "what was offered"],
			["category", "category (optional)"],
			["quantity", "how many (optional)"],
			["asking_unit_minor", `asked for one, ${MINOR} (optional)`],
		])}${form("buy-facts", "Fill in a lead", [
			["buy_lead_id", "lead id"],
			["category", "category (optional)"],
			["quantity", "how many (optional)"],
			["asking_unit_minor", `asked for one, ${MINOR} (optional)`],
		])}${form("purchase", "Record a purchase", [
			["buy_lead_id", "lead id (optional)"],
			["owner_words", "what it is (needed without a lead)"],
			["quantity", "how many"],
			["unit_cost_minor", `paid for one, ${MINOR}`],
			["provenance", "where it came from (optional)"],
		])}`,
	)}${block(
		active === undefined
			? "Buying limits: none active, nothing is judged"
			: `Buying limits: version ${active.version} is active`,
		html`${table(
			"Buying limits",
			[
				col("Version", "num"),
				col("State", "status"),
				col("Rules", "wide"),
				col("", "status"),
			],
			limits.map((row) => ({
				cells: [
					row.version,
					statusPill(row.status),
					buyingRules(row.rules, fmt),
					row.status === "draft"
						? act("limits-activate", "Activate", { version: `${row.version}` })
						: row.status === "active"
							? act("limits-off", "Turn off")
							: "-",
				],
			})),
			"No version yet.",
		)}${form("limits-draft", "Draft a version for one category", [
			["currency", "currency such as CAD"],
			["category", "category"],
			["maximum_unit_minor", `the most for one, ${MINOR}`],
			["opening_bps", "where a counter opens: 6000 is 60 percent of it"],
			["maximum_quantity", "the most units at once"],
		])}`,
		"A version with several categories is drafted with the assistant",
	)}`;
	return page({
		title: "Buying",
		active: "/resale/buying",
		fmt,
		body,
	});
}

export function salesPage(
	sales: Rows<typeof listSales>,
	returns: Awaited<ReturnType<typeof returnsOf>>,
	fmt: Formatter,
): SafeHtml {
	const backOf = (id: string) =>
		returns
			.filter((row) => row.saleId === id)
			.reduce((n, row) => n + row.quantity, 0);
	const body = html`${pagehead({
		title: "Sales",
		lede: "Records of what you sold. Card details have no place here; margins are for you only.",
	})}${block(
		"Sales",
		html`${table(
			"Sales",
			[
				col("When", "time"),
				col("Item · Sale id", "wide"),
				col("Units · Back", "num"),
				col("Subtotal", "num"),
				col("Tax", "num"),
				col("Total", "num"),
				col("Margin", "num"),
				col("Paid by", "label"),
			],
			sales.map(({ sale, title }) => ({
				cells: [
					fmt.time(sale.soldAt),
					stack(text(title), sale.id),
					stack(`${sale.quantity}`, `${backOf(sale.id)}`),
					fmt.money(sale.subtotalMinor, sale.currency),
					fmt.money(sale.taxMinor, sale.currency),
					fmt.money(sale.totalMinor, sale.currency),
					fmt.money(marginOf(sale.netMinor, sale.costMinor), sale.currency),
					label(sale.paymentMethod),
				],
			})),
			"No sale is recorded.",
		)}${form("return", "Record a return", [
			["sale_id", "sale id"],
			["quantity", "how many came back"],
			["refund_minor", `given back in all, ${MINOR}`],
			["reason", "why it came back", undefined, RETURN_REASONS],
		])}`,
		"A sale is recorded on the item's page",
	)}`;
	return page({
		title: "Sales",
		active: "/resale/sales",
		fmt,
		body,
	});
}
