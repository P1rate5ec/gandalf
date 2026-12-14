/**
 * Lane quotes (D-166): a drafter proposes the lines of an estimate from the owner's words and the
 * price book's codes. It proposes and nothing else; the office checks every line against the price
 * book (src/services/office/quote_draft.ts) and the owner edits and accepts. It is never given a
 * price, a cost or a customer's name: only codes, descriptions and units.
 */
import type { EstimateProposal } from "../../domain/office/estimate_proposal.js";

export interface CatalogueItem {
	readonly code: string;
	readonly description: string;
	readonly unit: string;
}

export interface DrafterInput {
	readonly owner_words: string;
	readonly catalogue: readonly CatalogueItem[];
}

/** A fixed word: never request, reply or provider text. */
export type DrafterFailure =
	| "timeout"
	| "aborted"
	| "provider_error"
	| "bad_answer";

export type DrafterResult =
	| { readonly ok: true; readonly proposal: EstimateProposal }
	| { readonly ok: false; readonly code: DrafterFailure };

export interface EstimateDrafter {
	/** Shown with a proposal: where it came from. Never a key. */
	readonly name: string;
	/** Never throws. */
	draft(input: DrafterInput, signal: AbortSignal): Promise<DrafterResult>;
}
