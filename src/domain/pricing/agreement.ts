import type { Decision } from "./decision.js";
import { formatBpsForSpeech, formatMoneyForSpeech } from "./speech.js";

/** Deterministic text of a proposed agreement. Never describes a binding sale. */
export function summarizeProposedAgreement(
	decision: Decision,
	product: { sku: string; name: string },
	quantity: number,
): string {
	const unit = decision.unit_price_cents;
	const total = decision.total_cents;
	if (
		decision.kind !== "accept" ||
		unit === undefined ||
		total === undefined ||
		!decision.currency
	) {
		return "No agreement has been reached, so there is no price to confirm.";
	}
	const currency = decision.currency;
	const money = (cents: number) => formatMoneyForSpeech(cents, currency);
	const lines = [
		`Proposed agreement: ${quantity} ${product.name} at ${money(unit)} each, for a total of ${money(total)}.`,
	];
	const conditions = decision.concessions
		.filter((item) => item.reason.startsWith("condition:"))
		.map((item) => item.reason.slice("condition:".length));
	if (conditions.length > 0)
		lines.push(`Conditions: ${conditions.join(", ")}.`);
	const terms = decision.required_terms;
	if (terms) {
		if (terms.deposit_cents !== undefined && terms.deposit_bps !== undefined) {
			lines.push(
				`Deposit: ${money(terms.deposit_cents)} (${formatBpsForSpeech(terms.deposit_bps)} of the total).`,
			);
		}
		if (terms.delivery_fee_cents !== undefined) {
			lines.push(`Delivery fee: ${money(terms.delivery_fee_cents)}.`);
		}
		if (terms.tax_note !== undefined) lines.push(`Tax: ${terms.tax_note}`);
		if (terms.warranty_text !== undefined)
			lines.push(`Warranty: ${terms.warranty_text}`);
		lines.push(
			`This proposal is valid for ${terms.validity_days} ${terms.validity_days === 1 ? "day" : "days"}.`,
		);
	}
	if (decision.requires_owner_approval) {
		lines.push("This agreement is subject to owner approval.");
	}
	return lines.join(" ");
}
