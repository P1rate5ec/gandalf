import { formatMoneyForSpeech } from "../pricing/index.js";
import type { TaxStatus } from "./vocabulary.js";

/** The sentences the office's own code writes for a customer. No model words, no guess. */

export interface Amounts {
	readonly currency: string;
	readonly total_minor: number;
	readonly tax_status: TaxStatus;
}

/** "unknown" is never read as zero: the words say tax is not in the total. */
export function taxWords(status: TaxStatus): string {
	switch (status) {
		case "unknown":
			return "tax not included";
		case "included":
			return "tax included in the prices";
		case "added":
			return "including tax";
	}
}

export const totalWords = (a: Amounts): string =>
	`${formatMoneyForSpeech(a.total_minor, a.currency)} ${a.currency} (${taxWords(a.tax_status)})`;

const from = (business: string | undefined) =>
	business === undefined ? "" : `${business}: `;

export function estimateMessage(input: {
	readonly business: string | undefined;
	readonly number: number;
	readonly title: string;
	readonly amounts: Amounts;
	readonly valid_until: string | null;
	readonly lines: readonly string[];
	/** D-166: where the customer reads and accepts it, when the site writes links. */
	readonly link?: string | undefined;
}): string {
	return [
		`${from(input.business)}your estimate no. ${input.number}, ${input.title}, comes to ${totalWords(input.amounts)}.`,
		...input.lines,
		...(input.link === undefined
			? []
			: [`To read it and accept it online: ${input.link}`]),
		input.valid_until === null
			? "Reply with any question."
			: `It holds until ${input.valid_until}. Reply with any question.`,
	].join("\n");
}

export function changeOrderMessage(input: {
	readonly business: string | undefined;
	readonly number: number;
	readonly title: string;
	readonly amounts: Amounts;
	readonly lines: readonly string[];
}): string {
	return [
		`${from(input.business)}change order no. ${input.number}, ${input.title}, adds ${totalWords(input.amounts)} to your job.`,
		...input.lines,
		"Nothing changes until you and we agree to it.",
	].join("\n");
}

export function invoiceMessage(input: {
	readonly business: string | undefined;
	readonly number: number;
	readonly title: string;
	readonly amounts: Amounts;
	readonly due_on: string;
	readonly lines: readonly string[];
}): string {
	return [
		`${from(input.business)}invoice no. ${input.number}, ${input.title}: ${totalWords(input.amounts)}, due ${input.due_on}.`,
		...input.lines,
		"Please never send a card number by message.",
	].join("\n");
}

/**
 * The message that carries a pay link (D-181). The amount is pricing's (what is still owed), the
 * address is the provider's hosted page, and the day it stops working is said. It waits for the
 * owner's yes like every other message.
 */
export function payLinkMessage(input: {
	readonly business: string | undefined;
	readonly number: number;
	readonly amount_minor: number;
	readonly currency: string;
	readonly url: string;
	/** Words for when the page stops taking a payment; null when no timezone is configured. */
	readonly until: string | null;
}): string {
	return [
		`${from(input.business)}you can pay invoice no. ${input.number} online, ${formatMoneyForSpeech(input.amount_minor, input.currency)} ${input.currency} still owed:`,
		input.url,
		...(input.until === null ? [] : [`The link works until ${input.until}.`]),
		"The card is typed on the payment page only. Please never send a card number by message.",
	].join("\n");
}

export function purchaseRequestMessage(input: {
	readonly business: string | undefined;
	readonly number: number;
	readonly items: string;
	readonly needed_by: string | null;
}): string {
	return [
		`${from(input.business)}purchase request no. ${input.number}. Please quote and tell us when you can deliver:`,
		input.items,
		...(input.needed_by === null ? [] : [`Needed by ${input.needed_by}.`]),
		"This is a request for a quote, not an order.",
	].join("\n");
}

export const lineWords = (line: {
	readonly description: string;
	readonly quantity: string;
	readonly unit: string;
	readonly amount_minor: number;
	readonly currency: string;
}): string =>
	`- ${line.description}: ${line.quantity} ${line.unit}, ${formatMoneyForSpeech(line.amount_minor, line.currency)}`;
