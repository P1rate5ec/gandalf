import { minorDigits, OFFICE_LEDGER_DIGITS } from "./currency_units.js";
import { isCents } from "./money_math.js";

/*
 * Online payment by link (D-181). The one place that says how much a pay link asks for and whether
 * a provider's word of a payment may be put on an invoice (invariant 4). Integer minor units with a
 * currency; never a float, never a model's number. The provider only carries the amount decided
 * here and reports it back; what it reports is checked against the link before a cent is recorded.
 */

export interface OwedInvoice {
	readonly state: string;
	readonly currency: string;
	readonly total_minor: number;
	readonly paid_minor: number;
}

export interface Money {
	readonly minor: number;
	readonly currency: string;
}

export type PayLinkRefusal =
	/** Not issued, or void: nothing is owed on it. */
	| "not_owed"
	/** Issued, with nothing left to pay. */
	| "nothing_due"
	/** The office ledger keeps hundredths; a currency with another minor unit is not asked for online. */
	| "unsupported_currency"
	/** The numbers on the invoice are not money this code trusts. */
	| "not_money";

export type PayLinkAmount =
	| { readonly ok: true; readonly amount: Money }
	| { readonly ok: false; readonly reason: PayLinkRefusal };

const OWED_STATES: readonly string[] = ["issued", "part_paid"];

/** What a pay link for this invoice asks for: all that is still owed, and nothing else. */
export function payLinkAmount(invoice: OwedInvoice): PayLinkAmount {
	if (!OWED_STATES.includes(invoice.state))
		return { ok: false, reason: "not_owed" };
	if (!isCents(invoice.total_minor) || !isCents(invoice.paid_minor))
		return { ok: false, reason: "not_money" };
	if (minorDigits(invoice.currency) !== OFFICE_LEDGER_DIGITS)
		return { ok: false, reason: "unsupported_currency" };
	const due = invoice.total_minor - invoice.paid_minor;
	if (due <= 0) return { ok: false, reason: "nothing_due" };
	return { ok: true, amount: { minor: due, currency: invoice.currency } };
}

export type OnlinePaymentRefusal =
	/** The provider reports another amount or currency than the link asked for. */
	| "amount_differs"
	/** The invoice is no longer owed (paid another way, or void). */
	| "not_owed"
	/** It would pay more than is still owed. */
	| "more_than_owed"
	/** The owner marked the invoice disputed (FL-415): money that comes in waits for his word. */
	| "invoice_disputed";

export type OnlinePaymentDecision =
	| { readonly apply: true; readonly amount: Money }
	| { readonly apply: false; readonly reason: OnlinePaymentRefusal };

/**
 * Whether a payment the provider reports goes on the invoice. Only when it is exactly what the
 * link asked for, the invoice is still owed, and it does not pay more than is owed. Anything else
 * is kept for the owner and the invoice is not touched.
 */
export function judgeOnlinePayment(input: {
	readonly link: Money;
	readonly reported: Money;
	readonly invoice: OwedInvoice;
	/** The owner marked the invoice disputed. Left out: read as not disputed (as before FL-415). */
	readonly disputed?: boolean;
}): OnlinePaymentDecision {
	const { link, reported, invoice } = input;
	if (
		!isCents(reported.minor) ||
		reported.minor === 0 ||
		reported.minor !== link.minor ||
		reported.currency.toUpperCase() !== link.currency ||
		link.currency !== invoice.currency
	)
		return { apply: false, reason: "amount_differs" };
	if (!OWED_STATES.includes(invoice.state))
		return { apply: false, reason: "not_owed" };
	if (input.disputed === true)
		return { apply: false, reason: "invoice_disputed" };
	if (invoice.paid_minor + link.minor > invoice.total_minor)
		return { apply: false, reason: "more_than_owed" };
	return { apply: true, amount: link };
}
