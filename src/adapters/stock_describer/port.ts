/**
 * A vision-capable describer of stock photos. It proposes words and nothing else; code checks
 * the proposal again (src/domain/resale/proposal.ts) and the owner confirms every fact.
 */
import type { PhotoType } from "../../domain/resale/images.js";
import type { StockProposal } from "../../domain/resale/proposal.js";

export interface DescriberPhoto {
	readonly media_type: PhotoType;
	readonly bytes: Uint8Array;
}

export interface DescriberInput {
	readonly photos: readonly DescriberPhoto[];
	readonly owner_words: string;
}

/** A fixed word: never request, reply or provider text. */
export type DescriberFailure =
	| "timeout"
	| "aborted"
	| "provider_error"
	| "bad_answer";

export type DescriberResult =
	| { readonly ok: true; readonly proposal: StockProposal }
	| { readonly ok: false; readonly code: DescriberFailure };

export interface StockDescriber {
	/** Shown with a proposal: where it came from. Never a key. */
	readonly name: string;
	/** Never throws. */
	describe(
		input: DescriberInput,
		signal: AbortSignal,
	): Promise<DescriberResult>;
}
