import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { priceBookItems } from "../../db/schema.js";
import {
	statesAmount,
	statesTaxClass,
	wholeMessages,
} from "../../domain/office/owner_words.js";
import {
	type PriceBookRow,
	parsePriceBookCsv,
	readItem,
} from "../../domain/office/price_book_csv.js";
import type { TaxClass } from "../../domain/office/vocabulary.js";
import { moneyWithCode } from "../../domain/pricing/index.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import {
	ENTERED,
	NOT_PLAIN,
	type Origin,
	OWNER_PAGE,
	ownerMessages,
	ownerQuotes,
} from "./owner_words.js";

/*
 * What the owner charges. Empty until they import a file or name an item; no price is ever
 * invented, and one bad row of a file stores nothing.
 */

export interface PriceBookItem extends PriceBookRow {
	readonly id: string;
	readonly is_active: boolean;
	readonly source: string;
	readonly is_seeded: boolean;
	readonly updated_at: Date;
}

type Row = typeof priceBookItems.$inferSelect;
/** What the owner may call it. */
const nameOf = (item: { code: string; description: string }) =>
	`${item.code} ${item.description}`;
const item = (row: Row): PriceBookItem => ({
	id: row.id,
	code: row.code,
	description: row.description,
	unit: row.unit,
	cost_minor: row.costMinor,
	price_minor: row.priceMinor,
	currency: row.currency,
	tax_class: row.taxClass as TaxClass,
	is_active: row.isActive,
	source: row.source,
	is_seeded: row.isSeeded,
	updated_at: row.updatedAt,
});

/** The business's own currency, or the refusal every priced act gives without one. */
export function businessCurrency(deps: ServiceDeps): OwnerResult<string> {
	const currency = deps.config.locale.currency;
	return currency === undefined
		? refuse(
				"not_allowed",
				"No business currency is configured, so nothing can be priced.",
			)
		: done(currency);
}

export async function listPriceBook(
	deps: ServiceDeps,
): Promise<PriceBookItem[]> {
	const rows = await deps.db
		.select()
		.from(priceBookItems)
		.orderBy(asc(priceBookItems.code));
	return rows.map(item);
}

/** Items in use whose code or description holds the words. */
export async function searchPriceBook(
	deps: ServiceDeps,
	query: string,
	limit = 20,
): Promise<PriceBookItem[]> {
	const words = query.trim().toLowerCase();
	const rows = await deps.db
		.select()
		.from(priceBookItems)
		.where(
			sql`${priceBookItems.isActive} and (position(${words} in lower(${priceBookItems.description})) > 0 or position(${words} in lower(${priceBookItems.code})) > 0)`,
		)
		.orderBy(asc(priceBookItems.code))
		.limit(limit);
	return rows.map(item);
}

export interface ImportCounts {
	readonly added: number;
	readonly changed: number;
	readonly unchanged: number;
}

const MAX_NAMED = 50;

function parse(deps: ServiceDeps, csv: string): OwnerResult<PriceBookRow[]> {
	const currency = businessCurrency(deps);
	if (!currency.ok) return currency;
	const parsed = parsePriceBookCsv(csv, currency.value);
	if (parsed.ok) return done(parsed.value);
	const named = parsed.error
		.slice(0, MAX_NAMED)
		.map((e) => `line ${e.line}: ${e.problem}`);
	const more = parsed.error.length - named.length;
	return refuse(
		"invalid_input",
		`Nothing was imported. ${named.join(". ")}.${more > 0 ? ` And ${more} more.` : ""}`,
	);
}

async function plan(deps: ServiceDeps, rows: readonly PriceBookRow[]) {
	const now = new Map(
		(await listPriceBook(deps)).map((i) => [i.code.toLowerCase(), i]),
	);
	return rows.map((row) => {
		const old = now.get(row.code.toLowerCase());
		const same =
			old !== undefined &&
			old.description === row.description &&
			old.unit === row.unit &&
			old.cost_minor === row.cost_minor &&
			old.price_minor === row.price_minor &&
			old.currency === row.currency &&
			old.tax_class === row.tax_class &&
			old.is_active;
		return { row, old, same };
	});
}

const counts = (
	planned: readonly { old: unknown; same: boolean }[],
): ImportCounts => ({
	added: planned.filter((p) => p.old === undefined).length,
	changed: planned.filter((p) => p.old !== undefined && !p.same).length,
	unchanged: planned.filter((p) => p.same).length,
});

/** What an import would do; stores nothing. */
export async function checkPriceBookCsv(
	deps: ServiceDeps,
	input: { csv: string },
): Promise<OwnerResult<ImportCounts>> {
	const rows = parse(deps, input.csv);
	return rows.ok ? done(counts(await plan(deps, rows.value))) : rows;
}

const values = (row: PriceBookRow, source: "csv" | "owner", at: Date) => ({
	description: row.description,
	unit: row.unit,
	costMinor: row.cost_minor,
	priceMinor: row.price_minor,
	currency: row.currency,
	taxClass: row.tax_class,
	isActive: true,
	source,
	isSeeded: false,
	updatedAt: at,
});

type Planned = Awaited<ReturnType<typeof plan>>[number];

const at = (row: PriceBookRow) =>
	`${moneyWithCode(row.price_minor, row.currency)} per ${row.unit}, cost ${row.cost_minor === null ? "not known" : moneyWithCode(row.cost_minor, row.currency)}, ${row.tax_class === "exempt" ? "tax exempt" : "taxed"}`;

/** Each item a file adds or changes, as the owner reads it: what it is now, what it will be. */
const changeLines = (planned: readonly Planned[]): string[] =>
	planned.flatMap(({ row, old, same }) =>
		same
			? []
			: [
					old === undefined
						? `new: ${row.code}, ${row.description}: ${at(row)}`
						: `${row.code}, ${row.description}: ${at(row)} (now ${old.description === row.description ? "" : `${old.description}: `}${at(old)}${old.is_active ? "" : ", out of use"})`,
				],
	);

/**
 * An agent's file. A file of the workspace may be the model's own, so every price, cost and tax
 * class it would change has to be in the owner's own words; a file of the owner's goes in on the
 * price book page.
 */
async function unspoken(
	deps: ServiceDeps,
	origin: Origin,
	planned: readonly Planned[],
): Promise<string[]> {
	if (origin.kind === "owner_page") return [];
	const said = await ownerMessages(deps, origin.task_id);
	const quotes = wholeMessages(said);
	const heard = (
		amount: number | null,
		was: number | null,
		row: PriceBookRow,
	) =>
		amount === null ||
		amount === was ||
		statesAmount(quotes, amount, row.currency, nameOf(row));
	return planned.flatMap(({ row, old, same }) =>
		same ||
		(heard(row.price_minor, old?.price_minor ?? null, row) &&
			heard(row.cost_minor, old?.cost_minor ?? null, row) &&
			(row.tax_class === (old?.tax_class ?? "standard") ||
				statesTaxClass(quotes, row.tax_class, {
					quotes,
					amount_minor: row.price_minor,
					currency: row.currency,
					item: nameOf(row),
				})))
			? []
			: [row.code],
	);
}

/** Every change an import would make, for the owner's yes. Stores nothing. */
export async function priceBookChanges(
	deps: ServiceDeps,
	input: { csv: string; origin: Origin },
): Promise<OwnerResult<ImportCounts & { changes: string[] }>> {
	const rows = parse(deps, input.csv);
	if (!rows.ok) return rows;
	const planned = await plan(deps, rows.value);
	const missing = await unspoken(deps, input.origin, planned);
	if (missing.length > 0) return notSaid(missing);
	return done({ ...counts(planned), changes: changeLines(planned) });
}

const notSaid = (codes: readonly string[]) =>
	refuse(
		"not_allowed",
		`Nothing was imported. These are not in the owner's own words: ${codes.slice(0, MAX_NAMED).join(", ")}. The owner states each price, or imports the file on the price book page.`,
	);

/** All rows or none. Items the file does not name stay as they are. */
export async function importPriceBookCsv(
	deps: ServiceDeps,
	input: {
		csv: string;
		/** What the owner approved; anything else is refused. */
		expect?: {
			added: number;
			changed: number;
			changes?: readonly string[];
		};
		origin?: Origin;
	},
): Promise<OwnerResult<ImportCounts>> {
	const rows = parse(deps, input.csv);
	if (!rows.ok) return rows;
	return inTransaction(deps, async (tx, txDeps) => {
		await tx.execute(
			sql`lock table ${priceBookItems} in share row exclusive mode`,
		);
		const planned = await plan(txDeps, rows.value);
		const summary = counts(planned);
		if (
			input.expect !== undefined &&
			(input.expect.added !== summary.added ||
				input.expect.changed !== summary.changed ||
				(input.expect.changes !== undefined &&
					input.expect.changes.join("\n") !== changeLines(planned).join("\n")))
		)
			return refuse(
				"not_allowed",
				"The price book changed since the file was checked. Check it again.",
			);
		const missing = await unspoken(txDeps, input.origin ?? OWNER_PAGE, planned);
		if (missing.length > 0) return notSaid(missing);
		const when = deps.clock.now();
		for (const { row, old, same } of planned) {
			if (same) continue;
			if (old === undefined)
				await tx.insert(priceBookItems).values({
					code: row.code,
					...values(row, "csv", when),
					createdAt: when,
				});
			else
				await tx
					.update(priceBookItems)
					.set(values(row, "csv", when))
					.where(eq(priceBookItems.id, old.id));
		}
		await auditOwner(tx, deps, "price_book_imported", "price_book", "all", {
			...summary,
		});
		return done(summary);
	});
}

const itemInput = z.strictObject({
	code: z.string().max(200),
	description: z.string().max(1000),
	unit: z.string().max(200),
	/** "" is not known. */
	cost: z.string().max(40),
	price: z.string().max(40),
	tax_class: z.string().max(40),
});

/** Adds one item, or replaces the one with the same code. */
export async function savePriceBookItem(
	deps: ServiceDeps,
	input: z.input<typeof itemInput>,
	stated: { origin: Origin; words: string } = {
		origin: OWNER_PAGE,
		words: ENTERED,
	},
): Promise<OwnerResult<{ item_id: string; created: boolean }>> {
	const parsed = itemInput.safeParse(input);
	if (!parsed.success)
		return refuse("invalid_input", "A field is missing or too long.");
	const currency = businessCurrency(deps);
	if (!currency.ok) return currency;
	const row = readItem(
		{ ...parsed.data, currency: currency.value },
		currency.value,
	);
	if (!row.ok) return refuse("invalid_input", `${row.error.join("; ")}.`);
	const quotes =
		stated.origin.kind === "owner_page"
			? []
			: await ownerQuotes(deps, stated.origin, stated.words);
	if (stated.origin.kind !== "owner_page") {
		const { price_minor, cost_minor } = row.value;
		const heard = [
			price_minor,
			...(cost_minor === null ? [] : [cost_minor]),
		].every((n) => statesAmount(quotes, n, currency.value, nameOf(row.value)));
		if (!heard)
			return refuse(
				"not_allowed",
				`The price is not in the owner's own words${NOT_PLAIN} Ask the owner for it.`,
			);
	}
	return inTransaction(deps, async (tx) => {
		const at = deps.clock.now();
		const [old] = await tx
			.select({ id: priceBookItems.id, taxClass: priceBookItems.taxClass })
			.from(priceBookItems)
			.where(
				sql`lower(${priceBookItems.code}) = ${row.value.code.toLowerCase()}`,
			)
			.for("update");
		/* An agent keeps the tax class there is (a new item's is standard) or quotes the owner. */
		if (
			stated.origin.kind !== "owner_page" &&
			row.value.tax_class !== (old?.taxClass ?? "standard") &&
			!statesTaxClass(quotes, row.value.tax_class, {
				quotes,
				amount_minor: row.value.price_minor,
				currency: currency.value,
				item: nameOf(row.value),
			})
		)
			return refuse(
				"not_allowed",
				`The tax class is not in the owner's own words${NOT_PLAIN} Ask the owner whether it is taxed.`,
			);
		const id = old?.id ?? deps.ids.uuid();
		if (old === undefined)
			await tx.insert(priceBookItems).values({
				id,
				code: row.value.code,
				...values(row.value, "owner", at),
				createdAt: at,
			});
		else
			await tx
				.update(priceBookItems)
				.set(values(row.value, "owner", at))
				.where(eq(priceBookItems.id, id));
		await auditOwner(
			tx,
			deps,
			old === undefined ? "price_book_item_added" : "price_book_item_changed",
			"price_book_item",
			id,
			{
				price_minor: row.value.price_minor,
				cost_minor: row.value.cost_minor,
			},
		);
		return done({ item_id: id, created: old === undefined });
	});
}

/** Out of use: no new line can be priced from it; old documents keep their own amounts. */
export async function setPriceBookItemActive(
	deps: ServiceDeps,
	input: { code: string; active: boolean },
): Promise<OwnerResult<{ item_id: string }>> {
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.update(priceBookItems)
			.set({ isActive: input.active, updatedAt: deps.clock.now() })
			.where(eq(priceBookItems.code, input.code))
			.returning({ id: priceBookItems.id });
		if (row === undefined)
			return refuse("not_found", "There is no item with that code.");
		await auditOwner(
			tx,
			deps,
			input.active ? "price_book_item_shown" : "price_book_item_hidden",
			"price_book_item",
			row.id,
		);
		return done({ item_id: row.id });
	});
}
