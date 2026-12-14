import { eq } from "drizzle-orm";
import type {
	DrafterFailure,
	EstimateDrafter,
} from "../../adapters/estimate_drafter/port.js";
import { priceBookItems } from "../../db/schema.js";
import type { TaxClass } from "../../domain/office/vocabulary.js";
import { redactCardNumbers } from "../../domain/safety/redact_card_numbers.js";
import type { ServiceDeps } from "../deps.js";
import { auditOwner } from "../follow_ups/owner_common.js";
import { type DraftLine, quantityOrOne } from "./quote_templates.js";

/*
 * Lane quotes (D-166): "Draft it for me". The owner describes the job (typed, or heard by the phone's
 * hold-to-talk); a drafter proposes lines from the price book's codes; every proposed line is checked
 * here, because a model's answer is untrusted input (invariant 3):
 * - a line whose code is an item in use, in the business's currency, becomes that item at its price
 *   today (description and unit from the price book, never the model's);
 * - any other line becomes "needs a price": its description only, no amount, no markup;
 * - a quantity that is not a plain number becomes 1, with a note to check it;
 * - no markup, discount or tax class ever comes from the model.
 * Nothing is stored: the owner edits the proposal on the phone and creates the estimate himself.
 * The drafter is sent codes, descriptions and units only: no price, cost or customer.
 */

export const MAX_DRAFT_WORDS = 2000;
/** The catalogue sent to the drafter: the items in use, at most this many. */
export const MAX_CATALOGUE = 500;
const DRAFT_TIMEOUT_MS = 60_000;

export interface Draft {
	readonly title: string;
	readonly lines: readonly DraftLine[];
	readonly questions: readonly string[];
	/** Where the proposal came from (the drafter's name), shown with it. */
	readonly source: string;
}

export type DraftOutcome =
	| { readonly ok: true; readonly draft: Draft }
	| {
			readonly ok: false;
			readonly code:
				| "drafter_off"
				| "no_price_book"
				| "bad_words"
				| DrafterFailure;
	  };

export async function draftFromWords(
	deps: ServiceDeps,
	drafter: EstimateDrafter | undefined,
	words: string,
	signal: AbortSignal = new AbortController().signal,
): Promise<DraftOutcome> {
	if (drafter === undefined) return { ok: false, code: "drafter_off" };
	// A card number never reaches the model (invariant 6).
	const said = redactCardNumbers(words).text.trim();
	if (said.length < 3 || said.length > MAX_DRAFT_WORDS)
		return { ok: false, code: "bad_words" };
	const currency = deps.config.locale.currency;
	const items = (
		await deps.db
			.select()
			.from(priceBookItems)
			.where(eq(priceBookItems.isActive, true))
			.orderBy(priceBookItems.code)
	).filter((i) => i.currency === currency);
	if (items.length === 0) return { ok: false, code: "no_price_book" };
	const catalogue = items.slice(0, MAX_CATALOGUE);
	const answer = await drafter.draft(
		{
			owner_words: said,
			catalogue: catalogue.map((i) => ({
				code: i.code,
				description: i.description,
				unit: i.unit,
			})),
		},
		AbortSignal.any([signal, AbortSignal.timeout(DRAFT_TIMEOUT_MS)]),
	);
	if (!answer.ok) return { ok: false, code: answer.code };
	const byCode = new Map(catalogue.map((i) => [i.code.toLowerCase(), i]));
	const lines: DraftLine[] = [];
	for (const proposed of answer.proposal.lines) {
		const q = quantityOrOne(proposed.quantity);
		const qNote = q.ok ? null : "Check the quantity.";
		const item =
			proposed.item_code === ""
				? undefined
				: byCode.get(proposed.item_code.toLowerCase());
		if (item !== undefined) {
			lines.push({
				item_code: item.code,
				description: "",
				quantity: q.quantity,
				unit: item.unit,
				unit_price_minor: null,
				book_price_minor: item.priceMinor,
				markup_bps: 0,
				tax_class: item.taxClass as TaxClass,
				status: "priced",
				note: qNote,
			});
			continue;
		}
		const description = proposed.description.slice(0, 200);
		if (description === "") continue;
		lines.push({
			item_code: null,
			description,
			quantity: q.quantity,
			unit: "",
			unit_price_minor: null,
			book_price_minor: null,
			markup_bps: 0,
			tax_class: "standard",
			status: "needs_price",
			note: [
				proposed.item_code === ""
					? "Not in the price book: give it a price."
					: "The code suggested is not in the price book: give it a price or choose an item.",
				qNote,
			]
				.filter((n) => n !== null)
				.join(" "),
		});
	}
	await auditOwner(
		deps.db,
		deps,
		"estimate_drafted_with_help",
		"drafter",
		drafter.name.slice(0, 80),
		{
			lines: lines.length,
			needs_price: lines.filter((l) => l.status === "needs_price").length,
		},
	);
	return {
		ok: true,
		draft: {
			title: answer.proposal.title,
			lines,
			questions: answer.proposal.questions,
			source: drafter.name,
		},
	};
}
