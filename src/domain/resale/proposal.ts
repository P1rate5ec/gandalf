import { z } from "zod";
import { extractMoneyAndPercentClaims } from "../safety/index.js";

/**
 * What a describer may say of an item: a proposal, untrusted, never a fact. There is no field
 * for a price, a quantity or where a thing came from: only the owner gives those.
 */
const line = (max: number) => z.string().max(max);

export const stockProposalSchema = z.strictObject({
	title: line(120),
	category: line(60),
	/** Only what is visible. */
	condition: line(500),
	/** Only what can be read off the photo. */
	measurements: z.array(line(80)).max(10),
	questions: z.array(line(200)).max(8),
});
export type StockProposal = z.infer<typeof stockProposalSchema>;

/** One line of plain text. */
export const plainLine = (text: string): string =>
	text.replace(/[\p{C}\p{Z}\s]+/gu, " ").trim();

export const statesMoneyOrPercent = (text: string): boolean =>
	extractMoneyAndPercentClaims(text).length > 0;

const clean = (text: string): string => {
	const one = plainLine(text);
	return statesMoneyOrPercent(one) ? "" : one;
};
const cleanList = (items: readonly string[]): string[] =>
	items.map(clean).filter((item) => item !== "");

/** The proposal, or undefined when it is not one. A field that states money comes back empty. */
export function parseStockProposal(raw: unknown): StockProposal | undefined {
	const parsed = stockProposalSchema.safeParse(raw);
	if (!parsed.success) return undefined;
	const p = parsed.data;
	return {
		title: clean(p.title),
		category: clean(p.category),
		condition: clean(p.condition),
		measurements: cleanList(p.measurements),
		questions: cleanList(p.questions),
	};
}
