import { z } from "zod";
import { plainLine, statesMoneyOrPercent } from "../resale/proposal.js";

/**
 * "Draft it for me" (lane quotes, D-166): what a drafter may propose for an estimate. Untrusted,
 * never a fact. There is no field for a price, a markup or a tax class: a line names a price book
 * code (checked against the price book by the office), or describes work that has no code, which
 * becomes a "needs a price" line for the owner. A description or question that states money or a
 * percentage comes back empty, so no invented price reaches the owner's screen as text either.
 */
const text = (max: number) => z.string().max(max);

export const MAX_PROPOSED_LINES = 30;

export const estimateProposalSchema = z.strictObject({
	title: text(200),
	lines: z
		.array(
			z.strictObject({
				/** A code from the catalogue given, or "" for work the catalogue does not hold. */
				item_code: text(40),
				description: text(200),
				/** A plain number as text, such as "12" or "2.5". */
				quantity: text(20),
			}),
		)
		.max(MAX_PROPOSED_LINES),
	questions: z.array(text(200)).max(8),
});
export type EstimateProposal = z.infer<typeof estimateProposalSchema>;

const clean = (value: string): string => {
	const one = plainLine(value);
	return statesMoneyOrPercent(one) ? "" : one;
};

/** The proposal, cleaned; undefined when it is not one. */
export function parseEstimateProposal(
	raw: unknown,
): EstimateProposal | undefined {
	const parsed = estimateProposalSchema.safeParse(raw);
	if (!parsed.success) return undefined;
	const p = parsed.data;
	return {
		title: clean(p.title),
		lines: p.lines.map((l) => ({
			item_code: plainLine(l.item_code),
			description: clean(l.description),
			quantity: plainLine(l.quantity),
		})),
		questions: p.questions.map(clean).filter((q) => q !== ""),
	};
}
