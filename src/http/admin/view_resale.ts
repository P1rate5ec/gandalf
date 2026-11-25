import type { Desk } from "../../services/resale/desk.js";
import type { itemListings } from "../../services/resale/listings.js";
import { PAYMENT_METHODS } from "../../services/resale/sales.js";
import type { listStock, stockRecord } from "../../services/resale/stock.js";
import {
	block,
	col,
	flags,
	label,
	note,
	pagehead,
	pill,
	said,
	stack,
	statusPill,
	table,
	text,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import {
	act,
	form,
	instantField,
	MINOR,
	RESALE_LEDE,
} from "./view_resale_common.js";

const itemLink = (id: string, title: string | null): SafeHtml =>
	html`<a href="/resale/stock/${id}">${title === null ? "Not named yet" : said(title)}</a>`;

export function resaleDeskPage(desk: Desk, fmt: Formatter): SafeHtml {
	const { currency } = desk;
	const body = html`${pagehead({
		title: "Resale desk",
		lede: RESALE_LEDE,
	})}<dl class="facts">${[
		["Available", desk.items.available ?? 0],
		["Proposed, not in the catalogue", desk.items.proposed ?? 0],
		["Requests waiting", desk.requests_waiting.length],
		["Offers waiting", desk.offers_waiting.length],
		["Goods offered", desk.buy_leads_open],
		["Listings out of date", desk.stale_listings],
	].map(
		([name, count]) => html`<dt>${name}</dt><dd>${count}</dd>`,
	)}</dl>${block(
		"Holds ending",
		html`${table(
			"Holds ending",
			[
				col("Ends", "time"),
				col("Product", "wide"),
				col("Units", "num"),
				col("State", "status"),
			],
			desk.holds.map((row) => ({
				cells: [
					fmt.time(row.ends_at),
					row.product,
					row.quantity,
					row.ended ? pill("Ended", "flag") : pill("Ends soon", "neutral"),
				],
			})),
			"No hold ends in the next three days.",
		)}${desk.holds.some((row) => row.ended) ? act("release-lapsed", "Give back what has ended") : ""}`,
		"Ended holds go back on sale when you say so, or at the next approval",
	)}${block(
		"Offers waiting for you",
		table(
			"Offers waiting",
			[col("Product", "wide"), col("Answered with", "label"), col("", "label")],
			desk.offers_waiting.map((row) => ({
				cells: [
					row.product,
					label(row.decision),
					html`<a href="/resale/inquiries/${row.conversation_id}">Open</a>`,
				],
			})),
			"No offer is waiting.",
		),
	)}${block(
		"Aged stock",
		desk.aged === null
			? note("How old is too old is not set.", "neutral")
			: table(
					"Aged stock",
					[col("Item", "wide"), col("For sale", "num"), col("Days", "num")],
					desk.aged.map((row) => ({
						cells: [itemLink(row.item_id, row.title), row.for_sale, row.days],
					})),
					"Nothing has waited that long.",
				),
	)}${block(
		currency === null ? "Margin by month" : `Margin by month, ${currency}`,
		html`${table(
			"Margin by month",
			[
				col("Month", "label"),
				col("Sales", "num"),
				col("Margin before returns", "num"),
				col("Known for", "num"),
				col("Returns", "num"),
				col("Given back", "num"),
			],
			desk.months.map((row) => ({
				cells: [
					fmt.month(row.month),
					row.sales,
					row.known === 0 ? "Unknown" : fmt.money(row.margin_minor, currency),
					`${row.known} of ${row.sales}`,
					row.returns,
					fmt.money(row.refunded_minor, currency),
				],
			})),
			"No sale is recorded.",
		)}${desk.currencies.length > 1 ? html`<p class="hint">Other currencies: ${desk.currencies.filter((c) => c !== currency).map((c) => html`<a href="/resale?currency=${c}">${c}</a> `)}</p>` : ""}`,
		"For you only; one currency at a time, months in the business's own days",
	)}`;
	return page({
		title: "Resale desk",
		active: "/resale",
		fmt,
		body,
	});
}

export function stockPage(
	rows: Awaited<ReturnType<typeof listStock>>,
	fmt: Formatter,
): SafeHtml {
	const body = html`${pagehead({
		title: "Stock",
		lede: "An item is in the catalogue only after you confirm it. Cost, place and origin stay here.",
	})}${block(
		"New item",
		html`${form("intake", "Start a proposal", [["owner_words", "what it is, in your words"]])}${form(
			"adopt",
			"Start a record for a product",
			[
				["sku", "product code in the catalogue"],
				["quantity", "how many are here"],
				["location", "where (optional)"],
				["unit_cost_minor", `cost of one, ${MINOR} (optional)`],
			],
		)}`,
	)}${block(
		"Items",
		table(
			"Stock items",
			[
				col("Item", "wide"),
				col("State", "status"),
				col("On hand · Held", "num"),
				col("Price", "num"),
				col("Cost", "num"),
				col("Place", "label"),
			],
			rows.map(({ item, product }) => ({
				cells: [
					stack(
						itemLink(item.id, item.title ?? item.ownerWords),
						html`${text(product?.sku)} ${flags({ is_seeded: item.isSeeded })}`,
					),
					statusPill(item.state),
					stack(`${item.quantityOnHand}`, `${item.quantityHeld}`),
					fmt.money(product?.listPriceCents ?? null, product?.currency ?? null),
					fmt.money(item.unitCostMinor, item.currency),
					text(item.location),
				],
			})),
		),
	)}`;
	return page({
		title: "Stock",
		active: "/resale/stock",
		fmt,
		body,
	});
}

type Record_ = NonNullable<Awaited<ReturnType<typeof stockRecord>>>;
interface Proposal {
	readonly title?: string | null;
	readonly category?: string | null;
	readonly condition?: string | null;
	readonly measurements?: readonly string[];
	readonly questions?: readonly string[];
}

function proposalBlock(record: Record_): SafeHtml {
	const proposal = record.item.proposal as Proposal | null;
	return block(
		"Proposal",
		proposal === null
			? note(
					"No proposal. Describing photos sends them to an outside service.",
					"neutral",
				)
			: table(
					"Proposal",
					[col("Field", "label"), col("Proposed", "wide")],
					(
						[
							["Title", proposal.title],
							["Category", proposal.category],
							["Visible condition", proposal.condition],
							["Visible sizes", (proposal.measurements ?? []).join("; ")],
							["Questions for you", (proposal.questions ?? []).join(" ")],
						] as const
					).map(([name, value]) => ({ cells: [name, said(value)] })),
				),
		"A machine's guess from the photos; nothing here is a fact until you confirm it",
	);
}

function confirmForm(record: Record_): SafeHtml {
	const { item } = record;
	const proposal = (item.proposal ?? {}) as Proposal;
	return block(
		"Confirm",
		html`${form(
			"confirm",
			"Put in the catalogue",
			[
				["title", "title", proposal.title ?? ""],
				[
					"category",
					"category (optional)",
					proposal.category ?? item.category ?? "",
				],
				["condition", "condition (optional)", proposal.condition ?? ""],
				[
					"measurements",
					"sizes (optional)",
					(proposal.measurements ?? []).join(", "),
				],
				[
					"quantity",
					item.quantityOnHand > 0
						? `${item.quantityOnHand} from the purchase`
						: "how many",
				],
				["list_price_minor", `price, ${MINOR} (optional)`],
				["unit_cost_minor", `cost of one, ${MINOR} (optional)`],
				["currency", "currency such as CAD (optional)"],
				["location", "where it is (optional)"],
				["provenance", "where it came from (optional)"],
				["sku", "product code (optional)"],
			],
			{ item_id: item.id },
		)}${act("discard", "Discard this proposal", { item_id: item.id })}`,
		"Read every field: what you send is what becomes true",
	);
}

function factsBlocks(
	record: Record_,
	listings: Awaited<ReturnType<typeof itemListings>>,
	channels: readonly string[],
	fmt: Formatter,
): SafeHtml {
	const { item, product } = record;
	return html`${block(
		"Record",
		table(
			"Record",
			[col("Fact", "label"), col("Value", "wide")],
			[
				["State", label(item.state)],
				["Product code", text(product?.sku)],
				["Category", text(item.category)],
				["Condition", text(item.condition)],
				["Sizes", text(item.measurements)],
				[
					"On hand",
					`${item.quantityOnHand}, ${item.quantityHeld} of them held`,
				],
				["Returned, sold", `${item.quantityReturned}, ${item.quantitySold}`],
				[
					"Price",
					fmt.money(product?.listPriceCents ?? null, product?.currency ?? null),
				],
				["Cost of one", fmt.money(item.unitCostMinor, item.currency)],
				["Place", text(item.location)],
				["Origin", text(item.provenance)],
			].map(([name, value]) => ({ cells: [name ?? "", value ?? ""] })),
		),
	)}${block(
		"Change",
		html`${form(
			"change",
			"Change the count",
			[
				[
					"change",
					"what changes",
					undefined,
					["write_off", "restock", "count"],
				],
				["quantity", "how many"],
			],
			{ item_id: item.id },
		)}${form(
			"facts",
			"Save these facts",
			[
				["title", "title", item.title ?? ""],
				["category", "category", item.category ?? ""],
				["condition", "condition", item.condition ?? ""],
				["measurements", "sizes", item.measurements ?? ""],
				[
					"list_price_minor",
					`price, ${MINOR}`,
					product?.listPriceCents?.toString() ?? "",
				],
				[
					"unit_cost_minor",
					`cost of one, ${MINOR}`,
					item.unitCostMinor?.toString() ?? "",
				],
				["location", "place", item.location ?? ""],
				["provenance", "origin", item.provenance ?? ""],
			],
			{ item_id: item.id },
		)}${form(
			"sale",
			"Record a sale",
			[
				["quantity", "how many"],
				["unit_price_minor", `price of one, ${MINOR}`],
				["payment_method", "paid by", undefined, PAYMENT_METHODS],
				["contact_id", "buyer's contact id (optional)"],
				["product_request_id", "request id (optional)"],
				instantField("sold_at", "when, or empty for now"),
			],
			{ item_id: item.id },
		)}`,
	)}${block(
		"Listings",
		html`${table(
			"Listings",
			[
				col("Channel", "label"),
				col("Text", "wide"),
				col("State", "status"),
				col("", "status"),
			],
			listings.map((row) => ({
				cells: [
					row.channel,
					stack(said(row.title), said(row.body)),
					html`${statusPill(row.status)}${row.stale ? pill("Out of date", "flag") : ""}`,
					html`${row.status === "draft" ? act("listing-approve", "Approve", { listing_id: row.id, item_id: item.id }) : ""}${row.status === "approved" ? html`${act("listing-export", "Export", { listing_id: row.id, item_id: item.id })}${act("listing-published", "I published it", { listing_id: row.id, item_id: item.id })}` : ""}${row.status === "withdrawn" ? "" : act("listing-withdraw", "Withdraw", { listing_id: row.id, item_id: item.id })}`,
				],
			})),
			"No listing yet.",
		)}${
			channels.length === 0
				? note("No place to list things is set.", "neutral")
				: form(
						"listing-draft",
						"Draft a listing",
						[
							[
								"channel",
								"where",
								undefined,
								channels.map((c) => [c, c] as const),
							],
							["title", "title (optional: written from the record)"],
							["body", "text (optional: written from the record)"],
						],
						{ item_id: item.id },
					)
		}`,
		"The text may state only what the record holds; you post it yourself",
	)}${block(
		"Movements",
		table(
			"Movements",
			[
				col("When", "time"),
				col("What", "label"),
				col("On hand", "num"),
				col("Held", "num"),
				col("By", "label"),
			],
			record.movements.map((m) => ({
				cells: [
					fmt.time(m.at),
					label(m.kind),
					m.onHandDelta,
					m.heldDelta,
					m.recordedBy,
				],
			})),
		),
		"Kept as they happened; none is changed or removed",
	)}`;
}

export function stockItemPage(
	record: Record_,
	listings: Awaited<ReturnType<typeof itemListings>>,
	options: {
		readonly channels: readonly string[];
		readonly photos: boolean;
		readonly describer: boolean;
	},
	fmt: Formatter,
): SafeHtml {
	const { item } = record;
	const title = item.title ?? "Proposed item";
	const open = item.state === "proposed" && item.confirmedAt === null;
	const body = html`${pagehead({
		title,
		tags: html`${statusPill(item.state)}${flags({ is_seeded: item.isSeeded })}`,
		lede: item.ownerWords === null ? RESALE_LEDE : said(item.ownerWords),
	})}${block(
		"Photos",
		html`${record.photos.map((photo, i) => html`<a href="/resale/photos/${photo.id}"><img src="/resale/photos/${photo.id}" alt="Photo ${i + 1}" width="180" loading="lazy"></a> `)}${
			options.photos
				? html`<form class="desk-card desk-actions" method="post" enctype="multipart/form-data" action="/resale/photo"><input type="hidden" name="item_id" value="${item.id}"><input type="file" name="photo" accept="image/jpeg,image/png,image/webp" aria-label="Photo"><button type="submit">Add a photo</button></form>`
				: note("No photo folder is set up.", "neutral")
		}${options.describer && record.photos.length > 0 ? act("describe", "Send the photos to be described", { item_id: item.id }) : ""}`,
	)}${open ? html`${proposalBlock(record)}${confirmForm(record)}` : item.confirmedAt === null ? "" : factsBlocks(record, listings, options.channels, fmt)}`;
	return page({
		title,
		active: "/resale/stock",
		fmt,
		body,
		detail: true,
	});
}
