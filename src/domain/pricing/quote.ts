import { err, ok, type Result } from "../shared/result.js";
import {
	addCents,
	BPS_DENOMINATOR,
	bpsOfRoundHalfUp,
	isCents,
	isQuantity,
	MAX_AMOUNT_MINOR_UNITS,
	multiplyCents,
} from "./money_math.js";

export type QuoteErrorCode =
	| "price_unknown"
	| "inactive_product"
	| "invalid_quantity"
	| "currency_unknown"
	| "invalid_fee"
	| "invalid_tax"
	| "amount_overflow"
	| "currency_mismatch";
export type QuoteError = { code: QuoteErrorCode; message: string };

export type QuoteProductInput = {
	product: {
		sku: string;
		name: string;
		list_price_cents: number | null;
		currency: string | null;
		quantity_on_hand: number | null;
		is_active: boolean;
	};
	quantity: number;
	tax: { mode: "unknown" | "included" | "added"; rate_bps?: number };
	fees: {
		id: string;
		label: string;
		amount_cents: number;
		applies_to: "order" | "unit";
		/** ISO 4217; a fee is never added to a product priced in another currency. */
		currency: string;
	}[];
};

export type Availability =
	| "in_stock"
	| "insufficient_stock"
	| "out_of_stock"
	| "unknown";

export type Quote = {
	sku: string;
	quantity: number;
	unit_price_cents: number;
	subtotal_cents: number;
	fees: { id: string; label: string; amount_cents: number }[];
	tax:
		| { status: "unknown" }
		| { status: "included" }
		| { status: "added"; rate_bps: number; amount_cents: number };
	/** null when tax is unknown: a total is never guessed. */
	total_cents: number | null;
	currency: string;
	availability: Availability;
	/** Every cents amount in the quote, for the spoken-claims ledger. */
	facts: number[];
};

function fail(code: QuoteErrorCode, message: string) {
	return err<QuoteError>({ code, message });
}

function availabilityOf(onHand: number | null, quantity: number): Availability {
	if (onHand === null || !Number.isSafeInteger(onHand) || onHand < 0) {
		return "unknown";
	}
	if (onHand === 0) return "out_of_stock";
	return onHand >= quantity ? "in_stock" : "insufficient_stock";
}

/** A whole, non-negative number of minor units that is above the money limit. */
function isOverLimit(value: number): boolean {
	return Number.isSafeInteger(value) && value > MAX_AMOUNT_MINOR_UNITS;
}

/**
 * Price a catalog product. Tax base is subtotal plus fees (assumption, documented);
 * tax rounds half up. Every configured fee is listed. Unknown tax leaves the total null.
 * D-026: a quantity above MAX_QUANTITY is invalid_quantity; any amount, line total, fee,
 * tax or total above MAX_AMOUNT_MINOR_UNITS is amount_overflow; a fee whose currency is
 * not the product's is currency_mismatch. Nothing is wrapped, clamped or mixed.
 */
export function quoteProduct(
	input: QuoteProductInput,
): Result<Quote, QuoteError> {
	const { product, quantity, tax } = input;
	if (!product.is_active) {
		return fail("inactive_product", `Product ${product.sku} is not active.`);
	}
	if (!isQuantity(quantity)) {
		return fail(
			"invalid_quantity",
			"Quantity must be a positive whole number within the quantity limit.",
		);
	}
	const unit = product.list_price_cents;
	if (unit !== null && isOverLimit(unit)) {
		return fail("amount_overflow", `The price of ${product.sku} is too large.`);
	}
	if (!isCents(unit)) {
		return fail("price_unknown", `No price is set for ${product.sku}.`);
	}
	if (!product.currency) {
		return fail("currency_unknown", `No currency is set for ${product.sku}.`);
	}
	const subtotal = multiplyCents(unit, quantity);
	if (subtotal === null) {
		return fail("amount_overflow", "The subtotal is too large to compute.");
	}
	const fees: Quote["fees"] = [];
	let base = subtotal;
	for (const fee of input.fees) {
		if (fee.currency !== product.currency) {
			return fail(
				"currency_mismatch",
				`Fee ${fee.id} is in ${fee.currency}, the product in ${product.currency}.`,
			);
		}
		if (isOverLimit(fee.amount_cents)) {
			return fail("amount_overflow", `Fee ${fee.id} is too large.`);
		}
		if (!isCents(fee.amount_cents)) {
			return fail("invalid_fee", `Fee ${fee.id} has an invalid amount.`);
		}
		const amount =
			fee.applies_to === "unit"
				? multiplyCents(fee.amount_cents, quantity)
				: fee.amount_cents;
		if (amount === null)
			return fail("amount_overflow", `Fee ${fee.id} is too large.`);
		fees.push({ id: fee.id, label: fee.label, amount_cents: amount });
		const next = addCents(base, amount);
		if (next === null) {
			return fail("amount_overflow", "The total is too large to compute.");
		}
		base = next;
	}
	let quoteTax: Quote["tax"];
	let total: number | null;
	if (tax.mode === "unknown") {
		quoteTax = { status: "unknown" };
		total = null;
	} else if (tax.mode === "included") {
		quoteTax = { status: "included" };
		total = base;
	} else {
		const rate = tax.rate_bps;
		if (
			rate === undefined ||
			!Number.isSafeInteger(rate) ||
			rate < 0 ||
			rate > BPS_DENOMINATOR
		) {
			return fail(
				"invalid_tax",
				"An added tax needs a rate between 0 and 10000 bps.",
			);
		}
		const amount = bpsOfRoundHalfUp(base, rate);
		const withTax = amount === null ? null : addCents(base, amount);
		if (amount === null || withTax === null) {
			return fail("amount_overflow", "The total is too large to compute.");
		}
		quoteTax = { status: "added", rate_bps: rate, amount_cents: amount };
		total = withTax;
	}
	const facts = new Set<number>([unit, subtotal]);
	for (const fee of fees) facts.add(fee.amount_cents);
	if (quoteTax.status === "added") facts.add(quoteTax.amount_cents);
	if (total !== null) facts.add(total);
	return ok({
		sku: product.sku,
		quantity,
		unit_price_cents: unit,
		subtotal_cents: subtotal,
		fees,
		tax: quoteTax,
		total_cents: total,
		currency: product.currency,
		availability: availabilityOf(product.quantity_on_hand, quantity),
		facts: [...facts].sort((a, b) => a - b),
	});
}
