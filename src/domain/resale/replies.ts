import {
	type Decision,
	formatMoneyForSpeech,
	summarizeProposedAgreement,
} from "../pricing/index.js";

/**
 * The words a buyer is written. Code's own sentences: the only amounts in them are the list
 * price and what the decision itself says, so no minimum can be in one. Every answer that is
 * not a price is the same sentence, whatever the reason was.
 */

export type ReplyInput =
	| {
			readonly kind: "inquiry";
			readonly product: { sku: string; name: string };
			readonly price_minor: number | null;
			readonly currency: string | null;
			readonly for_sale: number;
	  }
	| {
			readonly kind: "offer";
			readonly product: { sku: string; name: string };
			readonly quantity: number;
			readonly decision: Decision;
	  };

const NOT_FINAL = "It is not final until the owner confirms it.";

const priced = (minor: number, currency: string): string => {
	const money = formatMoneyForSpeech(minor, currency);
	return money.endsWith(currency) ? money : `${money} ${currency}`;
};

export function composeReply(input: ReplyInput): string {
	const { name } = input.product;
	if (input.kind === "inquiry") {
		if (input.for_sale < 1)
			return `Thank you for asking about the ${name}. It is not available at the moment.`;
		return input.price_minor === null || input.currency === null
			? `Thank you for asking about the ${name}. It is available. We will get back to you about the price.`
			: `Thank you for asking about the ${name}. It is available at ${priced(input.price_minor, input.currency)}. Would you like to arrange a pickup or a delivery?`;
	}
	const { decision, quantity } = input;
	const { unit_price_cents: unit, total_cents: total, currency } = decision;
	if (decision.kind === "accept")
		return `Thank you for your offer on the ${name}. ${summarizeProposedAgreement(decision, input.product, quantity)} This proposal is not final until the owner confirms it.`;
	if (
		decision.kind === "counter" &&
		unit !== undefined &&
		total !== undefined &&
		currency !== null
	)
		return quantity === 1
			? `Thank you for your offer on the ${name}. We could do ${priced(unit, currency)}. ${NOT_FINAL}`
			: `Thank you for your offer on the ${name}. For ${quantity} we could do ${priced(unit, currency)} each, ${priced(total, currency)} in total. ${NOT_FINAL}`;
	return `Thank you for your offer on the ${name}. The owner will look at it and get back to you.`;
}
