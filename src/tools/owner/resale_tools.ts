import { z } from "zod";
import type { StockProposal } from "../../domain/resale/proposal.js";
import * as facts from "../../services/owner/approval_facts.js";
import { resaleDesk } from "../../services/resale/desk.js";
import {
	addPhotoFromInbox,
	describeItem,
	discardProposal,
	proposeItem,
} from "../../services/resale/intake.js";
import {
	approveListing,
	draftListing,
	exportListing,
	recordPublished,
	withdrawListing,
} from "../../services/resale/listings.js";
import { releaseLapsed } from "../../services/resale/requests.js";
import { changeStock, confirmItem } from "../../services/resale/stock.js";
import { about } from "./about.js";
import {
	answer,
	currency,
	deskOf,
	factList,
	factProblem,
	id,
	money,
	numberFact,
	orNull,
	textFact,
	textOrNone,
} from "./resale_common.js";
import { resaleFind } from "./resale_find.js";
import { RESALE_TRADE_TOOLS } from "./resale_trade_tools.js";
import { outside } from "./results.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/**
 * The resale desk, by conversation. Drafts and proposals run; whatever becomes a fact, a
 * price, an agreement or a sale waits for the owner's yes, with its figures in the question.
 */

const desk = defineOwnerTool({
	name: "resale_desk",
	scope: "owner",
	description:
		"What waits at the resale desk: stock counts, aged stock, holds ending, offers and requests waiting, and margin by month in one currency. Gives back holds that have ended.",
	args: z.strictObject({ currency: z.string().regex(/^$|^[A-Z]{3}$/) }),
	effects: () => ["crm_note"],
	summary: () => "look at the resale desk",
	async execute(ctx, args) {
		const deps = deskOf(ctx);
		const { lapsed } = await releaseLapsed(deps);
		const seen = await resaleDesk(deps, { currency: orNull(args.currency) });
		return {
			status: "ok",
			data: {
				holds_given_back: lapsed,
				currency: seen.currency,
				currencies: seen.currencies,
				items: seen.items,
				aged:
					seen.aged === null
						? "unknown: resale.aged_days is not configured"
						: seen.aged.map(({ title: _t, ...row }) => row),
				holds: seen.holds.map(({ product: _p, ends_at, ...row }) => ({
					...row,
					ends_at: ends_at.toISOString(),
				})),
				requests_waiting: seen.requests_waiting.map(
					({ product: _p, ...row }) => row,
				),
				offers_waiting: seen.offers_waiting.map(
					({ product: _p, ...row }) => row,
				),
				buy_leads_open: seen.buy_leads_open,
				stale_listings: seen.stale_listings,
				margin_by_month: seen.months,
			},
			untrusted: [
				...(seen.aged ?? []).flatMap((row) =>
					outside("stock_items.title", row.item_id, { title: row.title }),
				),
				...[...seen.holds, ...seen.requests_waiting].flatMap((row) =>
					outside("products.name", row.product_request_id, {
						product: row.product,
					}),
				),
			].slice(0, 60),
		};
	},
});

const intake = defineOwnerTool({
	name: "stock_intake",
	scope: "owner",
	description:
		"Start a stock item from the owner's words. A proposal: not in the catalogue until stock_confirm.",
	args: z.strictObject({ owner_words: z.string().min(1).max(2000) }),
	effects: () => ["draft"],
	summary: () => "start a stock proposal",
	execute: (ctx, a) => answer(proposeItem(deskOf(ctx), a)),
});

const photos = defineOwnerTool({
	name: "stock_photos",
	scope: "owner",
	description:
		'The photos the owner put in the resale inbox folder: list them (item_id and file ""), or add one to an item.',
	args: z.strictObject({
		item_id: z.string().max(36),
		file: textOrNone(200),
	}),
	effects: () => ["crm_note"],
	summary: (a) => (a.file === "" ? "list inbox photos" : "add a photo"),
	async execute(ctx, a) {
		const deps = deskOf(ctx);
		if (a.file !== "" || a.item_id !== "")
			return answer(
				addPhotoFromInbox(deps, { item_id: a.item_id, name: a.file }),
			);
		if (deps.photos === undefined)
			return { status: "refused", code: "photos_off" };
		const files = await deps.photos.listInbox();
		return {
			status: "ok",
			data: { count: files.length },
			untrusted: files
				.slice(0, 50)
				.map((name, i) => ({ source: "resale.inbox", id: `${i}`, text: name })),
		};
	},
});

const proposalText = (proposal: StockProposal) =>
	outside("stock.proposal", "1", {
		title: proposal.title,
		category: proposal.category,
		condition: proposal.condition,
		measurements: proposal.measurements.join("; "),
		questions: proposal.questions.join(" "),
	});

const describe = defineOwnerTool({
	name: "stock_describe",
	scope: "owner",
	description:
		"Have an item's photos described: title, category, visible condition and sizes, and questions for the owner. Only a proposal. The photos leave this machine, so the owner is asked.",
	args: z.strictObject({ item_id: id }),
	effects: () => ["network"],
	summary: () => "send an item's photos to be described",
	record: about("item_id", facts.itemFacts),
	execute: (ctx, a) =>
		answer(
			describeItem(deskOf(ctx), a, ctx.signal),
			(v: { proposal: StockProposal }) => proposalText(v.proposal),
			(v: { item_id: string }) => ({ item_id: v.item_id }),
		),
});

const CONFIRM_FACTS = [
	"sku",
	"category",
	"condition",
	"measurements",
	"location",
	"unit_cost_minor",
	"list_price_minor",
	"provenance",
] as const;

const figures = (
	facts: readonly { name: string; value: string }[],
	code: string | undefined,
): string =>
	facts
		.flatMap((f) =>
			f.name.endsWith("_minor") && /^\d{1,10}$/.test(f.value)
				? [
						`${f.name === "unit_cost_minor" ? "cost" : "price"} ${code === undefined ? `${f.value} minor units` : money(Number(f.value), code)}`,
					]
				: [],
		)
		.map((part) => `, ${part}`)
		.join("");

const confirm = defineOwnerTool({
	name: "stock_confirm",
	scope: "owner",
	description:
		"Put a proposed item into the catalogue with the facts the owner gave. quantity 0 keeps what a recorded purchase put on hand. The owner is asked to approve it.",
	args: z.strictObject({
		item_id: id,
		title: z.string().min(1).max(120),
		quantity: z.int().min(0).max(100_000),
		currency,
		facts: factList(CONFIRM_FACTS),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`confirm a stock item: ${a.quantity === 0 ? "the purchased count" : `${a.quantity} units`}${figures(a.facts, a.currency)}`,
	refuse: (a) => factProblem(a.facts),
	record: about("item_id", facts.itemFacts),
	execute: (ctx, a) =>
		answer(
			confirmItem(deskOf(ctx), {
				item_id: a.item_id,
				title: a.title,
				quantity: a.quantity === 0 ? null : a.quantity,
				currency: a.currency,
				sku: textFact(a.facts, "sku") ?? null,
				category: textFact(a.facts, "category") ?? null,
				condition: textFact(a.facts, "condition") ?? null,
				measurements: textFact(a.facts, "measurements") ?? null,
				location: textFact(a.facts, "location") ?? null,
				provenance: textFact(a.facts, "provenance") ?? null,
				unit_cost_minor: numberFact(a.facts, "unit_cost_minor") ?? null,
				list_price_minor: numberFact(a.facts, "list_price_minor") ?? null,
			}),
		),
});

const CHANGE_FACTS = ["title", ...CONFIRM_FACTS.slice(1)] as unknown as [
	"title",
	"category",
	"condition",
	"measurements",
	"location",
	"unit_cost_minor",
	"list_price_minor",
	"provenance",
];
const WORDS = [
	"title",
	"category",
	"condition",
	"measurements",
	"location",
	"provenance",
] as const;
const FIGURES = ["unit_cost_minor", "list_price_minor"] as const;

const change = defineOwnerTool({
	name: "stock_change",
	scope: "owner",
	description:
		"Write off, put a returned unit back (restock), set a counted number (count), change facts, or discard a proposal. quantity is 0 for facts and discard. The owner is asked to approve it.",
	args: z.strictObject({
		item_id: id,
		change: z.enum(["write_off", "restock", "count", "facts", "discard"]),
		quantity: z.int().min(0).max(100_000),
		facts: factList(CHANGE_FACTS),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		a.change === "facts"
			? `change a stock item's ${a.facts.map((f) => f.name.replaceAll("_", " ")).join(", ")}${figures(a.facts, undefined)}`
			: a.change === "discard"
				? "discard a stock proposal"
				: `${a.change.replaceAll("_", " ")}: ${a.quantity}`,
	refuse: (a) =>
		a.change === "facts" && a.facts.length === 0
			? "no_facts"
			: factProblem(a.facts),
	record: about("item_id", facts.itemFacts),
	execute(ctx, a) {
		const deps = deskOf(ctx);
		const { item_id } = a;
		if (a.change === "discard")
			return answer(discardProposal(deps, { item_id }));
		if (a.change !== "facts")
			return answer(
				changeStock(deps, {
					item_id,
					change: a.change,
					quantity: a.quantity,
				}),
			);
		const facts: Record<string, string | number | null> = {};
		for (const name of WORDS) {
			const value = textFact(a.facts, name);
			if (value !== undefined) facts[name] = value;
		}
		for (const name of FIGURES) {
			const value = numberFact(a.facts, name);
			if (value !== undefined) facts[name] = value;
		}
		return answer(changeStock(deps, { item_id, change: "facts", facts }));
	},
});

const listing = defineOwnerTool({
	name: "listing_draft",
	scope: "owner",
	description:
		'Draft a listing for a configured channel. Title and body "" are written by code from the record; words of yours are refused if they state anything that is not in it.',
	args: z.strictObject({
		item_id: id,
		channel: z.string().min(1).max(40),
		title: textOrNone(500),
		body: textOrNone(20_000),
	}),
	effects: () => ["draft"],
	summary: (a) =>
		`draft a listing (${a.channel.replace(/[^a-z0-9_ -]/gi, "")})`,
	async execute(ctx, a) {
		const result = await draftListing(deskOf(ctx), {
			...a,
			title: orNull(a.title),
			body: orNull(a.body),
		});
		if (!result.ok)
			return {
				status: "refused",
				code: result.error.code,
				data: {
					message: result.error.message,
					...("problems" in result.error
						? { problems: result.error.problems }
						: {}),
				},
			};
		const { listing_id, title, body } = result.value;
		return {
			status: "ok",
			data: { listing_id },
			untrusted: outside("listing_drafts", listing_id, { title, body }),
		};
	},
});

const STEPS = {
	approve: approveListing,
	published: recordPublished,
	withdraw: withdrawListing,
	export: exportListing,
} as const;

const step = defineOwnerTool({
	name: "listing_step",
	scope: "owner",
	description:
		"approve a draft; export an approved one as text and photos; record that the owner published it himself, or withdraw it. Nothing is posted anywhere. All but export ask the owner.",
	args: z.strictObject({
		listing_id: id,
		step: z.enum(["approve", "export", "published", "withdraw"]),
	}),
	effects: (a) => (a.step === "export" ? ["draft"] : ["crm_record"]),
	summary: (a) =>
		a.step === "published"
			? "record that a listing was published"
			: `${a.step} a listing`,
	record: about("listing_id", facts.listingFacts),
	execute: (ctx, a) =>
		answer(STEPS[a.step](deskOf(ctx), { listing_id: a.listing_id })),
});

/** Withheld in a process with no photo folder. */
export const RESALE_PHOTO_TOOLS: readonly AnyOwnerTool[] = [photos, describe];

export const RESALE_TOOLS: readonly AnyOwnerTool[] = [
	desk,
	resaleFind,
	intake,
	confirm,
	change,
	listing,
	step,
	...RESALE_TRADE_TOOLS,
];
