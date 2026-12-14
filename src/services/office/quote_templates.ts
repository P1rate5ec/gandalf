import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { estimateTemplates, priceBookItems } from "../../db/schema.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import { TAX_CLASSES, type TaxClass } from "../../domain/office/vocabulary.js";
import { parseQuantity } from "../../domain/pricing/index.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { type EstimateView, getEstimate } from "./estimate_views.js";
import { businessCurrency } from "./price_book.js";

/*
 * Lane quotes (D-166): estimate templates. Saved from an estimate the owner made (its title, terms and
 * lines; never its customer or its notes), and opened as a starting point in the builder. A price
 * book line keeps its code, quantity and markup, never a price: it is priced from the price book as it
 * is the day the template is used. An item no longer in use comes back as "needs a price". The owner's
 * own lines keep the price he gave.
 */

export const templateLine = z.strictObject({
	item_code: z.string().min(1).max(40).nullable(),
	description: z.string().max(200),
	quantity: z.string().max(20),
	unit: z.string().max(20),
	/** The owner's price of one unit; null on a price book line. */
	unit_minor: z.number().int().min(0).nullable(),
	markup_bps: z.number().int().min(0).max(100_000),
	tax_class: z.enum(TAX_CLASSES),
});
export type TemplateLine = z.infer<typeof templateLine>;

/** A line ready for the phone's builder: what the price book says now. */
export interface DraftLine {
	readonly item_code: string | null;
	readonly description: string;
	readonly quantity: string;
	readonly unit: string;
	/** What the phone sends back: the owner's price; null on a price book line or a line to price. */
	readonly unit_price_minor: number | null;
	/** Shown only: a price book item's price today. */
	readonly book_price_minor: number | null;
	readonly markup_bps: number;
	readonly tax_class: TaxClass;
	readonly status: "priced" | "needs_price";
	/** Why the owner should look at it, in plain words. */
	readonly note: string | null;
}

export interface TemplateSummary {
	readonly id: string;
	readonly name: string;
	readonly title: string;
	readonly lines: number;
	readonly updated_at: Date;
}

export interface TemplateView {
	readonly id: string;
	readonly name: string;
	readonly title: string;
	readonly terms: string | null;
	readonly currency: string | undefined;
	readonly lines: readonly DraftLine[];
}

/** Lines against the price book as it is now. */
export async function resolveLines(
	deps: ServiceDeps,
	lines: readonly TemplateLine[],
): Promise<DraftLine[]> {
	const codes = [
		...new Set(
			lines.flatMap((l) => (l.item_code === null ? [] : [l.item_code])),
		),
	];
	const items =
		codes.length === 0
			? []
			: await deps.db
					.select()
					.from(priceBookItems)
					.where(inArray(priceBookItems.code, codes));
	const byCode = new Map(items.map((i) => [i.code, i]));
	const currency = deps.config.locale.currency;
	return lines.map((l): DraftLine => {
		if (l.item_code === null)
			return {
				item_code: null,
				description: l.description,
				quantity: l.quantity,
				unit: l.unit,
				unit_price_minor: l.unit_minor,
				book_price_minor: null,
				markup_bps: l.markup_bps,
				tax_class: l.tax_class,
				status: l.unit_minor === null ? "needs_price" : "priced",
				note: l.unit_minor === null ? "Give this line a price." : null,
			};
		const item = byCode.get(l.item_code);
		if (item === undefined || !item.isActive || item.currency !== currency)
			return {
				item_code: null,
				description: l.description || item?.description || l.item_code,
				quantity: l.quantity,
				unit: l.unit || item?.unit || "",
				unit_price_minor: null,
				book_price_minor: null,
				markup_bps: l.markup_bps,
				tax_class: "standard",
				status: "needs_price",
				note: `Item ${l.item_code} is no longer in the price book. Give this line a price or choose another item.`,
			};
		return {
			item_code: item.code,
			description: l.description,
			quantity: l.quantity,
			unit: item.unit,
			unit_price_minor: null,
			book_price_minor: item.priceMinor,
			markup_bps: l.markup_bps,
			tax_class: item.taxClass as TaxClass,
			status: "priced",
			note: null,
		};
	});
}

export async function listTemplates(
	deps: ServiceDeps,
): Promise<TemplateSummary[]> {
	const rows = await deps.db
		.select()
		.from(estimateTemplates)
		.where(isNull(estimateTemplates.archivedAt))
		.orderBy(asc(sql`lower(${estimateTemplates.name})`));
	return rows.map((r) => ({
		id: r.id,
		name: r.name,
		title: r.title,
		lines: Array.isArray(r.lines) ? r.lines.length : 0,
		updated_at: r.updatedAt,
	}));
}

export async function getTemplate(
	deps: ServiceDeps,
	id: string,
): Promise<TemplateView | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(estimateTemplates)
		.where(
			and(eq(estimateTemplates.id, id), isNull(estimateTemplates.archivedAt)),
		);
	if (row === undefined) return undefined;
	const parsed = z.array(templateLine).safeParse(row.lines);
	// A row that does not read is not shown as anything else: fail closed.
	if (!parsed.success) return undefined;
	return {
		id: row.id,
		name: row.name,
		title: row.title,
		terms: row.terms,
		currency: deps.config.locale.currency,
		lines: await resolveLines(deps, parsed.data),
	};
}

/** Saves an estimate's current version as a template under a new name. */
export async function saveTemplateFromEstimate(
	deps: ServiceDeps,
	input: { estimate_id: string; name: string },
): Promise<OwnerResult<{ template_id: string }>> {
	const currency = businessCurrency(deps);
	if (!currency.ok) return currency;
	const name = input.name.replace(/\s+/g, " ").trim();
	const problem = textProblem("name", name, 80);
	if (problem !== undefined || name === "")
		return refuse(
			"invalid_input",
			"Give the template a name of 1 to 80 characters.",
		);
	const estimate = await getEstimate(deps, input.estimate_id);
	if (estimate === undefined)
		return refuse("not_found", "There is no such estimate.");
	const lines = await linesOfEstimate(deps, estimate);
	const at = deps.clock.now();
	const [row] = await deps.db
		.insert(estimateTemplates)
		.values({
			id: deps.ids.uuid(),
			name,
			title: estimate.title,
			terms: estimate.terms,
			lines,
			createdAt: at,
			updatedAt: at,
		})
		.onConflictDoNothing()
		.returning({ id: estimateTemplates.id });
	if (row === undefined)
		return refuse("not_allowed", "A template with that name already exists.");
	await auditOwner(
		deps.db,
		deps,
		"estimate_template_saved",
		"estimate_template",
		row.id,
		{
			estimate_id: estimate.id,
			version: estimate.version,
			lines: lines.length,
		},
	);
	return done({ template_id: row.id });
}

/** An estimate's lines as template lines: codes for price book lines, the owner's prices for his. */
export async function linesOfEstimate(
	deps: ServiceDeps,
	estimate: EstimateView,
): Promise<TemplateLine[]> {
	const ids = estimate.lines.flatMap((l) =>
		l.price_book_item_id === null ? [] : [l.price_book_item_id],
	);
	const items =
		ids.length === 0
			? []
			: await deps.db
					.select({ id: priceBookItems.id, code: priceBookItems.code })
					.from(priceBookItems)
					.where(inArray(priceBookItems.id, ids));
	const codeOf = new Map(items.map((i) => [i.id, i.code]));
	return estimate.lines.map((l) => {
		const code =
			l.price_source === "price_book" && l.price_book_item_id !== null
				? (codeOf.get(l.price_book_item_id) ?? null)
				: null;
		return {
			item_code: code,
			description: l.description,
			quantity: l.quantity,
			unit: code === null ? l.unit : "",
			unit_minor: code === null ? l.unit_minor : null,
			markup_bps: l.markup_bps,
			tax_class: l.tax_class,
		};
	});
}

/** Sets a template aside; it is not listed again. */
export async function archiveTemplate(
	deps: ServiceDeps,
	id: string,
): Promise<OwnerResult<{ template_id: string }>> {
	if (!isUuid(id)) return refuse("not_found", "There is no such template.");
	const [row] = await deps.db
		.update(estimateTemplates)
		.set({ archivedAt: deps.clock.now(), updatedAt: deps.clock.now() })
		.where(
			and(eq(estimateTemplates.id, id), isNull(estimateTemplates.archivedAt)),
		)
		.returning({ id: estimateTemplates.id });
	if (row === undefined)
		return refuse("not_found", "There is no such template.");
	await auditOwner(
		deps.db,
		deps,
		"estimate_template_archived",
		"estimate_template",
		id,
	);
	return done({ template_id: id });
}

/** A quantity as the builder shows it: canonical, or "1" with a note when it is not one. */
export function quantityOrOne(text: string): { quantity: string; ok: boolean } {
	const q = parseQuantity(text.trim());
	return q.ok ? { quantity: q.value, ok: true } : { quantity: "1", ok: false };
}
