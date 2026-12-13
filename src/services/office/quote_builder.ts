import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { contacts, estimates, jobs, leads } from "../../db/schema.js";
import { TAX_CLASSES, type TaxClass } from "../../domain/office/vocabulary.js";
import {
	markupPercentText,
	officeLedgerDecimal,
} from "../../domain/pricing/index.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import {
	draftEstimate,
	type EstimateDone,
	lockEstimate,
	reviseEstimate,
} from "./estimates.js";
import { type LineInput, type PricedDocument, priceLines } from "./lines.js";
import { OWNER_PAGE } from "./owner_words.js";
import { businessCurrency, searchPriceBook } from "./price_book.js";

/*
 * Lane quotes (D-166): the phone's estimate builder. The phone sends lines as the owner built them:
 * a price book code and a quantity (and a markup), or a description with the owner's own unit price in
 * minor units. They become the office's line words here and are priced by the office's one pricer
 * (lines.ts, which calls src/domain/pricing): the phone never adds anything up, and a total it shows
 * is one the computer computed. A line with neither a code nor a price "needs a price" and refuses
 * the whole estimate until the owner gives one. The owner typed every line, so the origin is the
 * owner's (OWNER_PAGE: "entered by the owner").
 */

export const builderLine = z.strictObject({
	/** A price book code, or null for a line the owner prices. */
	item_code: z.string().trim().min(1).max(40).nullable(),
	/** "" takes the price book's description. */
	description: z.string().max(200),
	quantity: z.string().trim().min(1).max(20),
	/** "" for a price book line (its unit is the item's). */
	unit: z.string().max(20),
	/** The owner's price of one unit, in minor units; null for a price book line or a line not priced yet. */
	unit_price_minor: z.number().int().min(0).max(99_999_999_99).nullable(),
	markup_bps: z.number().int().min(0).max(100_000),
	tax_class: z.enum(TAX_CLASSES),
});
export type BuilderLine = z.infer<typeof builderLine>;
export const builderLines = z.array(builderLine).min(1).max(60);

/** The office's line words for the phone's lines; a refusal names the line. */
export function officeLines(
	deps: ServiceDeps,
	lines: readonly BuilderLine[],
): OwnerResult<LineInput[]> {
	const currency = businessCurrency(deps);
	if (!currency.ok) return currency;
	const out: LineInput[] = [];
	for (const [i, l] of lines.entries()) {
		const n = i + 1;
		const markup = markupPercentText(l.markup_bps);
		if (markup === undefined)
			return refuse("invalid_input", `Line ${n}: the markup is not valid.`);
		const markup_percent = l.markup_bps === 0 ? "" : markup;
		if (l.item_code !== null) {
			if (l.unit_price_minor !== null)
				return refuse(
					"invalid_input",
					`Line ${n}: a price book line takes its price from the price book.`,
				);
			out.push({
				item_code: l.item_code,
				description: l.description.trim(),
				quantity: l.quantity,
				unit: "",
				amount: "",
				tax_class: "standard",
				markup_percent,
				owner_words: "",
			});
			continue;
		}
		if (l.unit_price_minor === null)
			return refuse(
				"invalid_input",
				`Line ${n} needs a price: "${l.description.trim() || "a line"}". Give its price, or choose an item from the price book.`,
			);
		const amount = officeLedgerDecimal(l.unit_price_minor, currency.value);
		if (amount === undefined)
			return refuse(
				"not_allowed",
				`Prices in ${currency.value} are entered on the computer: the office keeps amounts in hundredths.`,
			);
		out.push({
			item_code: "",
			description: l.description,
			quantity: l.quantity,
			unit: l.unit,
			amount,
			tax_class: l.tax_class as TaxClass,
			markup_percent,
			owner_words: "",
		});
	}
	return done(out);
}

/** The computer's prices and totals for these lines; stores nothing. */
export async function priceBuilderLines(
	deps: ServiceDeps,
	lines: readonly BuilderLine[],
): Promise<OwnerResult<PricedDocument>> {
	const words = officeLines(deps, lines);
	if (!words.ok) return words;
	return priceLines(deps, OWNER_PAGE, words.value);
}

export interface QuoteInput {
	readonly contact_id: string;
	/** At most one of lead, job and product request; null for none. */
	readonly lead_id: string | null;
	readonly job_id: string | null;
	readonly product_request_id: string | null;
	readonly title: string;
	/** Only the owner sees them. */
	readonly notes: string;
	/** The customer sees and agrees to them. */
	readonly terms: string;
	/** "YYYY-MM-DD" or "" for none. */
	readonly valid_until: string;
	readonly lines: readonly BuilderLine[];
}

/** A draft estimate from the phone. For a job: its lead, and the estimate names the job. */
export async function createQuote(
	deps: ServiceDeps,
	input: QuoteInput,
): Promise<OwnerResult<EstimateDone>> {
	const subjects = [input.lead_id, input.job_id, input.product_request_id];
	if (subjects.filter((s) => s !== null).length > 1)
		return refuse(
			"invalid_input",
			"An estimate is for one lead, one job or one product request.",
		);
	let lead_id = input.lead_id ?? "";
	if (input.job_id !== null) {
		const [job] = isUuid(input.job_id)
			? await deps.db
					.select({ contactId: jobs.contactId, leadId: jobs.leadId })
					.from(jobs)
					.where(eq(jobs.id, input.job_id))
			: [];
		if (job === undefined || job.contactId !== input.contact_id)
			return refuse("invalid_input", "That job is not this contact's.");
		lead_id = job.leadId ?? "";
	}
	const words = officeLines(deps, input.lines);
	if (!words.ok) return words;
	const made = await draftEstimate(
		deps,
		{
			contact_id: input.contact_id,
			lead_id,
			product_request_id: input.product_request_id ?? "",
			title: input.title,
			notes: input.notes,
			terms: input.terms,
			valid_until: input.valid_until,
			lines: words.value,
		},
		OWNER_PAGE,
	);
	if (!made.ok || input.job_id === null) return made;
	await deps.db
		.update(estimates)
		.set({ jobId: input.job_id })
		.where(eq(estimates.id, made.value.estimate_id));
	await auditOwner(
		deps.db,
		deps,
		"estimate_for_job",
		"estimate",
		made.value.estimate_id,
		{ job_id: input.job_id },
	);
	return made;
}

/** A new version from the phone. Only a draft is changed unless `reopen` (the owner's word). */
export async function reviseQuote(
	deps: ServiceDeps,
	input: {
		estimate_id: string;
		/** What the owner saw: refused when the estimate is at another version now. */
		version: number;
		title: string;
		notes: string;
		terms: string;
		valid_until: string;
		lines: readonly BuilderLine[];
		reopen: boolean;
	},
): Promise<OwnerResult<EstimateDone>> {
	const words = officeLines(deps, input.lines);
	if (!words.ok) return words;
	const seen = await inTransaction(deps, async (tx) => {
		const row = await lockEstimate(tx, input.estimate_id);
		return row === undefined
			? refuse("not_found", "There is no such estimate.")
			: row.version !== input.version
				? refuse(
						"not_allowed",
						"The estimate has changed since. Look at it again.",
					)
				: done(row.version);
	});
	if (!seen.ok) return seen;
	return reviseEstimate(
		deps,
		{
			estimate_id: input.estimate_id,
			title: input.title,
			notes: input.notes,
			terms: input.terms,
			valid_until: input.valid_until,
			lines: words.value,
			reopen: input.reopen,
		},
		OWNER_PAGE,
	);
}

/** What an estimate can be for: the contact's open leads and jobs. */
export async function subjectsOf(deps: ServiceDeps, contact_id: string) {
	if (!isUuid(contact_id)) return undefined;
	const [contact] = await deps.db
		.select({ id: contacts.id })
		.from(contacts)
		.where(and(eq(contacts.id, contact_id), isNull(contacts.deletedAt)))
		.limit(1);
	if (contact === undefined) return undefined;
	const [openLeads, openJobs] = await Promise.all([
		deps.db
			.select({
				id: leads.id,
				job_type: leads.jobType,
				status: leads.status,
			})
			.from(leads)
			.where(
				and(
					eq(leads.contactId, contact_id),
					inArray(leads.status, [
						"new",
						"contacted",
						"qualified",
						"estimate_scheduled",
						"quoted",
					]),
				),
			)
			.limit(20),
		deps.db
			.select({
				id: jobs.id,
				lead_id: jobs.leadId,
				status: jobs.status,
				job_type: leads.jobType,
			})
			.from(jobs)
			.leftJoin(leads, eq(leads.id, jobs.leadId))
			.where(and(eq(jobs.contactId, contact_id), ne(jobs.status, "cancelled")))
			.limit(20),
	]);
	return { leads: openLeads, jobs: openJobs };
}

/** Price book items in use for a search on the phone (empty words: the first items). */
export const priceBookForPhone = (
	deps: ServiceDeps,
	words: string,
	limit = 30,
) => searchPriceBook(deps, words.slice(0, 60), limit);
