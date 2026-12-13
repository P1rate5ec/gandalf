import { and, asc, eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import { officeLines, priceBookItems } from "../../db/schema.js";
import {
	MAX_EXCERPT,
	type Quote,
	statesAmount,
	statesPercent,
	statesTaxClass,
} from "../../domain/office/owner_words.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import type { PriceSource, TaxClass } from "../../domain/office/vocabulary.js";
import {
	checkMarkup,
	type DocumentTotals,
	parseDecimalMoney,
	parseQuantity,
	priceDocument,
	priceLine,
} from "../../domain/pricing/index.js";
import type { DbOrTx, ServiceDeps, Tx } from "../deps.js";
import { done, type OwnerResult, refuse } from "../follow_ups/owner_common.js";
import { ENTERED, NOT_PLAIN, type Origin, ownerQuotes } from "./owner_words.js";
import { businessCurrency } from "./price_book.js";

/*
 * The priced lines of estimates, change orders and invoices. The model never sets a price: a
 * line's price is a price book item in use, or an amount that stands in the owner's own words.
 * Anything else refuses the whole document, with the line named.
 */

export const lineInput = z.strictObject({
	/** A price book code; "" for an amount the owner stated. */
	item_code: z.string().max(40),
	/** "" takes the price book's description. */
	description: z.string().max(200),
	quantity: z.string().max(20),
	/** "" for a price book line: its unit is the item's. */
	unit: z.string().max(20),
	/** The price of one unit, as the owner stated it; "" for a price book line. */
	amount: z.string().max(20),
	/** Only for an amount the owner stated; an agent's is standard unless the words say exempt. */
	tax_class: z.enum(["standard", "exempt"]),
	/** "" for none; "15" is 15 percent. */
	markup_percent: z.string().max(10),
	/** The owner's words that hold the amount and the markup; "" for a plain price book line. */
	owner_words: z.string().max(600),
});
export type LineInput = z.infer<typeof lineInput>;
export const linesInput = z.array(lineInput).min(1).max(60);

export interface PricedLine {
	readonly description: string;
	readonly unit: string;
	readonly quantity: string;
	readonly unit_minor: number;
	readonly markup_bps: number;
	readonly amount_minor: number;
	readonly tax_class: TaxClass;
	readonly price_source: PriceSource;
	readonly price_book_item_id: string | null;
	readonly owner_words: string | null;
}

export interface PricedDocument extends DocumentTotals {
	readonly currency: string;
	readonly lines: readonly PricedLine[];
}

function markupBps(text: string): number | undefined {
	if (text.trim() === "") return 0;
	const parsed = parseDecimalMoney(text.trim());
	return parsed.ok && parsed.value <= 100_000 ? parsed.value : undefined;
}

/** Each line of the words is its own excerpt; each has to be the owner's. */
async function heard(
	deps: ServiceDeps,
	origin: Extract<Origin, { kind: "agent" }>,
	words: string,
): Promise<{ text: string; quotes: readonly Quote[] }[]> {
	const excerpts = words
		.split("\n")
		.map((w) => w.trim())
		.filter((w) => w !== "" && w.length <= MAX_EXCERPT);
	const said: { text: string; quotes: readonly Quote[] }[] = [];
	for (const text of excerpts) {
		const quotes = await ownerQuotes(deps, origin, text);
		if (quotes.length === 0) return [];
		said.push({ text, quotes });
	}
	return said;
}

async function priceOne(
	deps: ServiceDeps,
	origin: Origin,
	currency: string,
	input: LineInput,
): Promise<OwnerResult<PricedLine>> {
	const bad = (message: string) => refuse("invalid_input", message);
	const quantity = parseQuantity(input.quantity.trim());
	if (!quantity.ok) return bad(quantity.error.message);
	const markup = markupBps(input.markup_percent);
	if (markup === undefined) return bad("The markup is not a percentage.");
	// D-166: the business's own ceiling, decided in pricing.
	const allowed = checkMarkup(markup, deps.config.pricing.max_markup_percent);
	if (!allowed.ok) return bad(allowed.error.message);
	const code = input.item_code.trim();
	const onPage = origin.kind === "owner_page";
	const words =
		origin.kind === "owner_page" || input.owner_words.trim() === ""
			? []
			: await heard(deps, origin, input.owner_words);
	const quoted = words.map((w) => w.text).join(" / ");
	if (
		!onPage &&
		markup > 0 &&
		!words.some((w) => statesPercent(w.quotes, markup))
	)
		return refuse(
			"not_allowed",
			`The markup is not in the owner's own words${NOT_PLAIN} Ask the owner for it.`,
		);

	let base: Omit<PricedLine, "quantity" | "markup_bps" | "amount_minor">;
	if (code !== "") {
		if (input.amount.trim() !== "")
			return bad("A price book line takes its price from the price book.");
		const [item] = await deps.db
			.select()
			.from(priceBookItems)
			.where(eq(priceBookItems.code, code));
		if (item === undefined || !item.isActive)
			return refuse(
				"not_found",
				"There is no such item in use in the price book.",
			);
		if (item.currency !== currency)
			return refuse(
				"not_allowed",
				"The item is priced in another currency than the business's.",
			);
		base = {
			description: input.description.trim() || item.description,
			unit: item.unit,
			unit_minor: item.priceMinor,
			tax_class: item.taxClass as TaxClass,
			price_source: "price_book",
			price_book_item_id: item.id,
			owner_words: markup === 0 ? null : onPage ? ENTERED : quoted,
		};
	} else {
		const amount = parseDecimalMoney(input.amount.trim());
		if (!amount.ok)
			return refuse(
				"not_allowed",
				"A line needs a price book item or an amount the owner stated.",
			);
		if (
			!onPage &&
			!words.some((w) =>
				statesAmount(w.quotes, amount.value, currency, input.description),
			)
		)
			return refuse(
				"not_allowed",
				`The amount is not in the price book and not in the owner's own words${NOT_PLAIN} Ask the owner for it.`,
			);
		if (
			!onPage &&
			(input.tax_class === "exempt") !==
				words.some((w) =>
					statesTaxClass(w.quotes, "exempt", {
						quotes: words
							.filter((one) =>
								statesAmount(
									one.quotes,
									amount.value,
									currency,
									input.description,
								),
							)
							.flatMap((one) => one.quotes),
						amount_minor: amount.value,
						currency,
						item: input.description,
					}),
				)
		)
			return refuse(
				"not_allowed",
				`Whether a line is taxed is the owner's to say: standard, unless their own words say plainly that it is exempt${NOT_PLAIN}`,
			);
		const unit = textProblem("unit", input.unit, 20);
		if (unit !== undefined) return bad(`${unit}.`);
		base = {
			description: input.description.trim(),
			unit: input.unit.trim(),
			unit_minor: amount.value,
			tax_class: input.tax_class,
			price_source: "owner",
			price_book_item_id: null,
			owner_words: onPage ? ENTERED : quoted,
		};
	}
	const problem = textProblem("description", base.description, 200);
	if (problem !== undefined) return bad(`${problem}.`);
	const priced = priceLine({
		quantity: quantity.value,
		unit_minor: base.unit_minor,
		markup_bps: markup,
	});
	return priced.ok
		? done({
				...base,
				quantity: quantity.value,
				markup_bps: markup,
				amount_minor: priced.value,
			})
		: bad(priced.error.message);
}

/** Totals of lines that are already priced, with the tax the configuration gives. */
export function totalsOf(
	deps: ServiceDeps,
	currency: string,
	lines: readonly PricedLine[],
): OwnerResult<PricedDocument> {
	const totals = priceDocument(lines, deps.config.pricing.tax);
	return totals.ok
		? done({ ...totals.value, currency, lines })
		: refuse("invalid_input", totals.error.message);
}

export async function priceLines(
	deps: ServiceDeps,
	origin: Origin,
	input: readonly LineInput[],
): Promise<OwnerResult<PricedDocument>> {
	const parsed = linesInput.safeParse(input);
	if (!parsed.success)
		return refuse("invalid_input", "The lines are missing or not complete.");
	const currency = businessCurrency(deps);
	if (!currency.ok) return currency;
	const lines: PricedLine[] = [];
	for (const [i, one] of parsed.data.entries()) {
		const line = await priceOne(deps, origin, currency.value, one);
		if (!line.ok)
			return refuse(line.error.code, `Line ${i + 1}: ${line.error.message}`);
		lines.push(line.value);
	}
	return totalsOf(deps, currency.value, lines);
}

export type LineOwner =
	| { readonly estimate_id: string; readonly version: number }
	| { readonly change_order_id: string }
	| { readonly invoice_id: string };

const ownerColumns = (owner: LineOwner) => ({
	estimateId: "estimate_id" in owner ? owner.estimate_id : null,
	version: "estimate_id" in owner ? owner.version : null,
	changeOrderId: "change_order_id" in owner ? owner.change_order_id : null,
	invoiceId: "invoice_id" in owner ? owner.invoice_id : null,
});

export async function storeLines(
	tx: Tx,
	deps: ServiceDeps,
	owner: LineOwner,
	lines: readonly PricedLine[],
): Promise<void> {
	await tx.insert(officeLines).values(
		lines.map((line, i) => ({
			id: deps.ids.uuid(),
			...ownerColumns(owner),
			seq: i + 1,
			description: line.description,
			unit: line.unit,
			quantity: line.quantity,
			unitMinor: line.unit_minor,
			markupBps: line.markup_bps,
			amountMinor: line.amount_minor,
			taxClass: line.tax_class,
			priceSource: line.price_source,
			priceBookItemId: line.price_book_item_id,
			ownerWords: line.owner_words,
		})),
	);
}

/** "2.5000" is how the database writes 2.5. */
const trimmed = (quantity: string) =>
	quantity.includes(".") ? quantity.replace(/\.?0+$/, "") : quantity;

export async function readLines(
	db: DbOrTx,
	owner: LineOwner,
): Promise<PricedLine[]> {
	const where: SQL | undefined =
		"estimate_id" in owner
			? and(
					eq(officeLines.estimateId, owner.estimate_id),
					eq(officeLines.version, owner.version),
				)
			: "change_order_id" in owner
				? eq(officeLines.changeOrderId, owner.change_order_id)
				: eq(officeLines.invoiceId, owner.invoice_id);
	const rows = await db
		.select()
		.from(officeLines)
		.where(where)
		.orderBy(asc(officeLines.seq));
	return rows.map((row) => ({
		description: row.description,
		unit: row.unit,
		quantity: trimmed(row.quantity),
		unit_minor: row.unitMinor,
		markup_bps: row.markupBps,
		amount_minor: row.amountMinor,
		tax_class: row.taxClass as TaxClass,
		price_source: row.priceSource as PriceSource,
		price_book_item_id: row.priceBookItemId,
		owner_words: row.ownerWords,
	}));
}

/** The total columns of a stored document. */
export const totalColumns = (priced: PricedDocument) => ({
	currency: priced.currency,
	subtotalMinor: priced.subtotal_minor,
	taxStatus: priced.tax_status,
	taxRateBps: priced.tax_rate_bps,
	taxMinor: priced.tax_minor,
	totalMinor: priced.total_minor,
});
