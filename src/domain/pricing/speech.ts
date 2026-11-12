import { assertIntegerCents } from "../shared/money.js";
import type { Quote } from "./quote.js";

/** "$1,249.50" for USD and CAD, otherwise "1,249.50 EUR". Always two decimals. */
export function formatMoneyForSpeech(cents: number, currency: string): string {
	assertIntegerCents(cents);
	const sign = cents < 0 ? "-" : "";
	const absolute = Math.abs(cents);
	const whole = String(Math.floor(absolute / 100)).replace(
		/\B(?=(\d{3})+(?!\d))/g,
		",",
	);
	const amount = `${whole}.${String(absolute % 100).padStart(2, "0")}`;
	const code = currency.toUpperCase();
	return code === "USD" || code === "CAD"
		? `${sign}$${amount}`
		: `${sign}${amount} ${code}`;
}

/** "3 percent" style text for basis points: 2500 -> "25%", 825 -> "8.25%". */
export function formatBpsForSpeech(bps: number): string {
	return bps % 100 === 0 ? `${bps / 100}%` : `${(bps / 100).toFixed(2)}%`;
}

const AVAILABILITY_SENTENCE: Record<Quote["availability"], string> = {
	in_stock: "It is in stock.",
	insufficient_stock: "We don't have that many in stock right now.",
	out_of_stock: "That item is out of stock right now.",
	unknown: "I can't confirm current stock.",
};

/** Deterministic sentences; every amount spoken is in quote.facts. */
export function describeQuoteForSpeech(
	quote: Quote,
	productName?: string,
): string {
	const money = (cents: number) => formatMoneyForSpeech(cents, quote.currency);
	const parts = [
		`For ${quote.quantity} ${productName ?? quote.sku}, the price is ${money(quote.unit_price_cents)} each, which comes to ${money(quote.subtotal_cents)}.`,
	];
	for (const fee of quote.fees) {
		parts.push(
			`There is also a ${fee.label.toLowerCase()} of ${money(fee.amount_cents)}.`,
		);
	}
	if (quote.tax.status === "unknown") {
		parts.push(
			"The total is the amounts above plus applicable taxes, which I can't calculate yet.",
		);
	} else if (quote.tax.status === "included") {
		parts.push(
			`Taxes are included, for a total of ${money(quote.total_cents ?? 0)}.`,
		);
	} else {
		parts.push(
			`Tax is ${money(quote.tax.amount_cents)}, for a total of ${money(quote.total_cents ?? 0)}.`,
		);
	}
	parts.push(AVAILABILITY_SENTENCE[quote.availability]);
	return parts.join(" ");
}
