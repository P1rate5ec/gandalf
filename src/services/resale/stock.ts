import { desc, eq } from "drizzle-orm";
import { products, stockItems, stockMovements } from "../../db/schema.js";
import { MAX_AMOUNT_MINOR_UNITS } from "../../domain/pricing/index.js";
import {
	plainLine,
	statesMoneyOrPercent,
} from "../../domain/resale/proposal.js";
import { MAX_STOCK } from "../../domain/resale/stock.js";
import {
	inTransaction,
	isUuid,
	SQLSTATE_UNIQUE_VIOLATION,
	sqlState,
	type Tx,
} from "../deps.js";
import {
	audit,
	cleanText,
	done,
	lockItem,
	NO_ITEM,
	no,
	type ResaleDeps,
	type ResaleError,
	type ResaleResult,
	type StockItem,
} from "./common.js";
import { photosOf } from "./intake.js";
import { move } from "./movement.js";

/*
 * Stock records. Title, condition, sizes, count, place, cost and origin come from the owner;
 * the catalogue row gets the first three, the price and the count for sale, and nothing else.
 */

export interface ConfirmInput {
	readonly item_id: string;
	/** Null: code makes one. */
	readonly sku: string | null;
	readonly title: string;
	readonly category: string | null;
	readonly condition: string | null;
	readonly measurements: string | null;
	/** Null keeps what a recorded purchase already put on hand. */
	readonly quantity: number | null;
	readonly location: string | null;
	readonly unit_cost_minor: number | null;
	readonly list_price_minor: number | null;
	/** Null: the configured currency. */
	readonly currency: string | null;
	readonly provenance: string | null;
}

const bad = (error: ResaleError): { ok: false; error: ResaleError } => ({
	ok: false,
	error,
});

const isAmount = (n: number | null): boolean =>
	n === null ||
	(Number.isSafeInteger(n) && n >= 0 && n <= MAX_AMOUNT_MINOR_UNITS);
const isCount = (n: number): boolean =>
	Number.isSafeInteger(n) && n > 0 && n <= MAX_STOCK;

/** The currency of an amount: given or configured, one and the same when both are there. */
export function currencyFor(
	deps: ResaleDeps,
	given: string | null,
): ResaleResult<string | null> {
	const configured = deps.config.locale.currency ?? null;
	if (given === null) return done(configured);
	if (!/^[A-Z]{3}$/.test(given))
		return no("bad_currency", "The currency is a code such as CAD.");
	if (configured !== null && configured !== given)
		return no("other_currency", `Amounts are in ${configured}.`);
	return done(given);
}

/** Descriptive words never carry an amount: the price has its own field. */
function textProblem(
	texts: readonly (string | null)[],
): ResaleError | undefined {
	return texts.some((t) => t !== null && statesMoneyOrPercent(t))
		? no(
				"money_in_text",
				"Put the price in its own field, not in the title, condition or sizes.",
			).error
		: undefined;
}

const line = (text: string | null, max: number): string | null => {
	const clean = cleanText(text, max);
	return clean === null ? null : plainLine(clean) || null;
};

function describeForCatalogue(item: {
	condition: string | null;
	measurements: string | null;
}): string | null {
	return (
		[item.condition, item.measurements].filter((t) => t !== null).join(". ") ||
		null
	);
}

const newSku = (item_id: string): string =>
	`STK-${item_id.replace(/-/g, "").slice(-8).toUpperCase()}`;

/** The owner's confirmation: the item enters the catalogue with exactly these facts. */
export async function confirmItem(
	deps: ResaleDeps,
	input: ConfirmInput,
): Promise<ResaleResult<{ item_id: string; sku: string; product_id: string }>> {
	const title = line(input.title, 120);
	if (title === null) return no("no_title", "The item needs a title.");
	if (input.quantity !== null && !isCount(input.quantity))
		return no("bad_quantity", "The count is a whole number, one or more.");
	if (!isAmount(input.unit_cost_minor) || !isAmount(input.list_price_minor))
		return no("bad_amount", "An amount is out of range.");
	const currency = currencyFor(deps, input.currency);
	if (!currency.ok) return currency;
	if (
		currency.value === null &&
		(input.unit_cost_minor !== null || input.list_price_minor !== null)
	)
		return no("currency_unknown", "Say which currency the amounts are in.");
	const category = line(input.category, 60);
	const condition = line(input.condition, 500);
	const measurements = line(input.measurements, 300);
	const problem = textProblem([title, category, condition, measurements]);
	if (problem !== undefined) return bad(problem);
	const sku = input.sku === null ? null : line(input.sku, 64);
	if (sku !== null && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sku))
		return no("bad_sku", "A sku is letters, digits, dots, dashes.");

	const work = () =>
		inTransaction(deps, async (tx) => {
			const item = await lockItem(tx, input.item_id);
			if (item === undefined) return NO_ITEM;
			if (item.confirmedAt !== null)
				return no("already_confirmed", "The item is already confirmed.");
			if (item.state !== "proposed")
				return no("discarded", "This proposal was discarded.");
			if (
				item.quantityOnHand > 0 &&
				input.quantity !== null &&
				input.quantity !== item.quantityOnHand
			)
				return no("bad_quantity", "The recorded purchase has another count.");
			if (item.quantityOnHand === 0 && input.quantity === null)
				return no("bad_quantity", "Say how many there are.");
			const now = deps.clock.now();
			const product_id = deps.ids.uuid();
			const code = sku ?? newSku(item.id);
			await tx.insert(products).values({
				id: product_id,
				sku: code,
				name: title,
				description: describeForCatalogue({ condition, measurements }),
				category,
				listPriceCents: input.list_price_minor,
				currency: currency.value,
				quantityOnHand: 0,
				isActive: false,
				source: "resale",
				updatedAt: now,
			});
			const moved = await move(tx, deps, item, {
				kind: "opening",
				deltas: item.quantityOnHand > 0 ? {} : { on_hand: input.quantity ?? 0 },
				confirm: { product_id },
			});
			if (moved === false)
				return no("bad_quantity", "The count is out of range.");
			const cost = input.unit_cost_minor ?? item.unitCostMinor;
			await tx
				.update(stockItems)
				.set({
					title,
					category,
					condition,
					measurements,
					location: line(input.location, 120),
					provenance: line(input.provenance, 300) ?? item.provenance,
					unitCostMinor: cost,
					currency: currency.value ?? item.currency,
				})
				.where(eq(stockItems.id, item.id));
			await audit(tx, deps, "stock_confirmed", "stock_item", item.id, {
				product_id,
				quantity: moved.quantityOnHand,
			});
			return done({ item_id: item.id, sku: code, product_id });
		});
	try {
		return await work();
	} catch (error) {
		if (sqlState(error) === SQLSTATE_UNIQUE_VIOLATION)
			return no("sku_taken", "Another product has that sku.");
		throw error;
	}
}

/** Opening stock for a product that is already in the catalogue. */
export async function adoptProduct(
	deps: ResaleDeps,
	input: {
		sku: string;
		quantity: number;
		location: string | null;
		unit_cost_minor: number | null;
	},
): Promise<ResaleResult<{ item_id: string }>> {
	if (!isCount(input.quantity))
		return no("bad_quantity", "The count is a whole number, one or more.");
	if (!isAmount(input.unit_cost_minor))
		return no("bad_amount", "An amount is out of range.");
	return inTransaction(deps, async (tx) => {
		const [product] = await tx
			.select()
			.from(products)
			.where(eq(products.sku, input.sku.trim()))
			.for("update");
		if (product === undefined)
			return no("unknown_product", "There is no product with that sku.");
		const [taken] = await tx
			.select({ id: stockItems.id })
			.from(stockItems)
			.where(eq(stockItems.productId, product.id));
		if (taken !== undefined)
			return no("already_in_stock", "That product already has a stock record.");
		if (input.unit_cost_minor !== null && product.currency === null)
			return no("currency_unknown", "The product has no currency.");
		const item_id = deps.ids.uuid();
		const now = deps.clock.now();
		const [item] = await tx
			.insert(stockItems)
			.values({
				id: item_id,
				title: product.name,
				category: product.category,
				condition: product.description,
				location: line(input.location, 120),
				unitCostMinor: input.unit_cost_minor,
				currency: product.currency,
				isSeeded: product.isSeeded,
				createdAt: now,
				updatedAt: now,
			})
			.returning();
		const moved =
			item !== undefined &&
			(await move(tx, deps, item, {
				kind: "opening",
				deltas: { on_hand: input.quantity },
				confirm: { product_id: product.id },
			}));
		if (moved === false)
			return no("bad_quantity", "The count is out of range.");
		await audit(tx, deps, "stock_adopted", "stock_item", item_id, {
			product_id: product.id,
			quantity: input.quantity,
		});
		return done({ item_id });
	});
}

export interface FactChanges {
	readonly title?: string | null;
	readonly category?: string | null;
	readonly condition?: string | null;
	readonly measurements?: string | null;
	readonly location?: string | null;
	readonly provenance?: string | null;
	readonly unit_cost_minor?: number | null;
	readonly list_price_minor?: number | null;
}

export type StockChange =
	| {
			readonly item_id: string;
			readonly change: "write_off" | "restock" | "count";
			readonly quantity: number;
	  }
	| {
			readonly item_id: string;
			readonly change: "facts";
			readonly facts: FactChanges;
	  };

const NOT_ENOUGH = no("not_enough", "There are not that many to change.");

/** The owner's own corrections: a write-off, a returned unit put back, a count, a fact. */
export function changeStock(
	deps: ResaleDeps,
	input: StockChange,
): Promise<ResaleResult<{ item_id: string }>> {
	return inTransaction(deps, async (tx) => {
		const item = await lockItem(tx, input.item_id);
		if (item === undefined) return NO_ITEM;
		if (item.confirmedAt === null)
			return no("not_confirmed", "Confirm the item first.");
		if (input.change === "facts")
			return changeFacts(tx, deps, item, input.facts);
		const n = input.quantity;
		if (
			!Number.isSafeInteger(n) ||
			n < 0 ||
			(n === 0 && input.change !== "count")
		)
			return no("bad_quantity", "The count is a whole number.");
		if (input.change === "count") {
			const moved = await move(tx, deps, item, {
				kind: "count_correction",
				deltas: { on_hand: n - item.quantityOnHand },
			});
			if (moved === false)
				return no("bad_quantity", "That is fewer than are on hold.");
		} else if (input.change === "write_off") {
			// Units on the shelf first, then units that came back.
			const shelf = Math.min(n, item.quantityOnHand - item.quantityHeld);
			const moved = await move(tx, deps, item, {
				kind: "write_off",
				deltas: { on_hand: -shelf, returned: -(n - shelf) },
			});
			if (moved === false) return NOT_ENOUGH;
		} else {
			const moved = await move(tx, deps, item, {
				kind: "restock",
				deltas: { on_hand: n, returned: -n },
			});
			if (moved === false) return NOT_ENOUGH;
		}
		await audit(tx, deps, "stock_changed", "stock_item", item.id, {
			change: input.change,
			quantity: n,
		});
		return done({ item_id: item.id });
	});
}

async function changeFacts(
	tx: Tx,
	deps: ResaleDeps,
	item: StockItem,
	facts: FactChanges,
): Promise<ResaleResult<{ item_id: string }>> {
	const pick = (
		given: string | null | undefined,
		kept: string | null,
		max: number,
	) => (given === undefined ? kept : line(given, max));
	const next = {
		title: pick(facts.title, item.title, 120) ?? item.title,
		category: pick(facts.category, item.category, 60),
		condition: pick(facts.condition, item.condition, 500),
		measurements: pick(facts.measurements, item.measurements, 300),
		location: pick(facts.location, item.location, 120),
		provenance: pick(facts.provenance, item.provenance, 300),
	};
	const problem = textProblem([
		next.title,
		next.category,
		next.condition,
		next.measurements,
	]);
	if (problem !== undefined) return bad(problem);
	const cost =
		facts.unit_cost_minor === undefined
			? item.unitCostMinor
			: facts.unit_cost_minor;
	if (!isAmount(cost) || !isAmount(facts.list_price_minor ?? null))
		return no("bad_amount", "An amount is out of range.");
	const currency = item.currency ?? deps.config.locale.currency ?? null;
	if (
		currency === null &&
		(cost !== null || (facts.list_price_minor ?? null) !== null)
	)
		return no("currency_unknown", "Say which currency the amounts are in.");
	const now = deps.clock.now();
	await tx
		.update(stockItems)
		.set({ ...next, unitCostMinor: cost, currency, updatedAt: now })
		.where(eq(stockItems.id, item.id));
	if (item.productId !== null)
		await tx
			.update(products)
			.set({
				...(next.title === null ? {} : { name: next.title }),
				category: next.category,
				description: describeForCatalogue(next),
				...(facts.list_price_minor === undefined
					? {}
					: { listPriceCents: facts.list_price_minor }),
				currency,
				updatedAt: now,
			})
			.where(eq(products.id, item.productId));
	await audit(tx, deps, "stock_facts_changed", "stock_item", item.id, {
		fields: Object.keys(facts).sort(),
	});
	return done({ item_id: item.id });
}

export async function stockRecord(deps: ResaleDeps, item_id: string) {
	if (!isUuid(item_id)) return undefined;
	const [row] = await deps.db
		.select({ item: stockItems, product: products })
		.from(stockItems)
		.leftJoin(products, eq(products.id, stockItems.productId))
		.where(eq(stockItems.id, item_id));
	if (row === undefined) return undefined;
	const movements = await deps.db
		.select()
		.from(stockMovements)
		.where(eq(stockMovements.itemId, item_id))
		.orderBy(desc(stockMovements.at), desc(stockMovements.id))
		.limit(50);
	return { ...row, movements, photos: await photosOf(deps, item_id) };
}

export function listStock(deps: ResaleDeps, limit = 200) {
	return deps.db
		.select({ item: stockItems, product: products })
		.from(stockItems)
		.leftJoin(products, eq(products.id, stockItems.productId))
		.orderBy(desc(stockItems.updatedAt), desc(stockItems.id))
		.limit(limit);
}

/** Marks a fictional row as one, in the record and in the catalogue (the test drive's seed). */
export function markSeeded(deps: ResaleDeps, item_id: string): Promise<void> {
	return inTransaction(deps, async (tx) => {
		const item = await lockItem(tx, item_id);
		if (item === undefined) return;
		await tx
			.update(stockItems)
			.set({ isSeeded: true })
			.where(eq(stockItems.id, item.id));
		if (item.productId !== null)
			await tx
				.update(products)
				.set({ isSeeded: true })
				.where(eq(products.id, item.productId));
	});
}
