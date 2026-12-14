import { err, ok, type Result } from "../shared/result.js";
import {
	addCents,
	BPS_DENOMINATOR,
	bpsOfRoundHalfUp,
	isCents,
	toAmount,
} from "./money_math.js";

/**
 * Prices the lines of an estimate, change order or invoice (invariant 4: the only place).
 * Quantities are exact decimals with at most four places; a line is rounded once, half up.
 * Unknown tax never becomes a number: the total then leaves tax out and the document says so.
 */

export interface PricingProblem {
	readonly code:
		| "invalid_quantity"
		| "invalid_amount"
		| "invalid_markup"
		| "invalid_tax"
		| "amount_overflow"
		| "no_lines";
	readonly message: string;
}
const fail = (code: PricingProblem["code"], message: string) =>
	err<PricingProblem>({ code, message });

const QUANTITY_SCALE = 10_000n;
/** 1000 percent. */
export const MAX_MARKUP_BPS = 100_000;

/** Canonical decimal text ("2.50" is "2.5"): more than zero, at most 4 places. */
export function parseQuantity(text: string): Result<string, PricingProblem> {
	const match = /^(\d{1,12})(?:\.(\d{1,4}))?$/.exec(text);
	const whole = match?.[1]?.replace(/^0+(?=\d)/, "");
	if (whole === undefined || whole.length > 8)
		return fail(
			"invalid_quantity",
			"A quantity is a plain number above zero, with at most 4 decimals.",
		);
	const fraction = (match?.[2] ?? "").replace(/0+$/, "");
	const canonical = fraction === "" ? whole : `${whole}.${fraction}`;
	return scaled(canonical) > 0n
		? ok(canonical)
		: fail("invalid_quantity", "A quantity is above zero.");
}

const scaled = (quantity: string): bigint => {
	const [whole = "0", fraction = ""] = quantity.split(".");
	return BigInt(whole) * QUANTITY_SCALE + BigInt(fraction.padEnd(4, "0"));
};

/** "12.50" is 1250. Two decimals at most: nothing is rounded on the way in. */
export function parseDecimalMoney(
	text: string,
): Result<number, PricingProblem> {
	const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text);
	const amount =
		match?.[1] === undefined
			? null
			: toAmount(
					BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0")),
				);
	return amount === null
		? fail(
				"invalid_amount",
				"An amount is a plain number with at most 2 decimals, such as 1250.00.",
			)
		: ok(amount);
}

/**
 * Lane quotes (D-166): a markup within the business's ceiling, if it set one (whole percent),
 * and never above the domain's own. Refuses; never trims a markup down.
 */
export function checkMarkup(
	markup_bps: number,
	max_percent: number | undefined,
): Result<number, PricingProblem> {
	const ceiling =
		max_percent === undefined
			? MAX_MARKUP_BPS
			: Math.min(MAX_MARKUP_BPS, max_percent * 100);
	if (
		!Number.isSafeInteger(markup_bps) ||
		markup_bps < 0 ||
		markup_bps > ceiling
	)
		return fail(
			"invalid_markup",
			`A markup is between 0 and ${ceiling / 100} percent.`,
		);
	return ok(markup_bps);
}

/** 1250 basis points is "12.5": the text a line's markup is written in. */
export function markupPercentText(markup_bps: number): string | undefined {
	if (!Number.isSafeInteger(markup_bps) || markup_bps < 0) return undefined;
	const whole = Math.floor(markup_bps / 100);
	const rest = (markup_bps % 100)
		.toString()
		.padStart(2, "0")
		.replace(/0+$/, "");
	return rest === "" ? String(whole) : `${whole}.${rest}`;
}

export interface LineInput {
	readonly quantity: string;
	readonly unit_minor: number;
	readonly markup_bps: number;
}

/** quantity x unit price x (1 + markup), rounded once, half up. */
export function priceLine(input: LineInput): Result<number, PricingProblem> {
	const quantity = parseQuantity(input.quantity);
	if (!quantity.ok) return quantity;
	if (!isCents(input.unit_minor))
		return fail("invalid_amount", "A price is a whole number of minor units.");
	if (
		!Number.isSafeInteger(input.markup_bps) ||
		input.markup_bps < 0 ||
		input.markup_bps > MAX_MARKUP_BPS
	)
		return fail("invalid_markup", "A markup is between 0 and 1000 percent.");
	const denominator = QUANTITY_SCALE * BigInt(BPS_DENOMINATOR);
	const exact =
		scaled(quantity.value) *
		BigInt(input.unit_minor) *
		BigInt(BPS_DENOMINATOR + input.markup_bps);
	const amount = toAmount((exact + denominator / 2n) / denominator);
	return amount === null
		? fail("amount_overflow", "The line is too large to compute.")
		: ok(amount);
}

export interface DocumentTotals {
	readonly subtotal_minor: number;
	readonly tax_status: "unknown" | "included" | "added";
	readonly tax_rate_bps: number | null;
	readonly tax_minor: number | null;
	/** Without tax while the status is unknown. */
	readonly total_minor: number;
}

export interface TaxRule {
	readonly mode: "unknown" | "included" | "added";
	readonly rate_bps?: number | undefined;
}

export function priceDocument(
	lines: readonly {
		readonly amount_minor: number;
		readonly tax_class: "standard" | "exempt";
	}[],
	tax: TaxRule,
): Result<DocumentTotals, PricingProblem> {
	if (lines.length === 0) return fail("no_lines", "There are no lines.");
	let subtotal = 0;
	let taxable = 0;
	for (const line of lines) {
		if (!isCents(line.amount_minor))
			return fail("invalid_amount", "A line amount is not valid.");
		const next = addCents(subtotal, line.amount_minor);
		if (next === null)
			return fail("amount_overflow", "The total is too large to compute.");
		subtotal = next;
		if (line.tax_class === "standard") taxable += line.amount_minor;
	}
	const base = {
		subtotal_minor: subtotal,
		tax_rate_bps: null,
		tax_minor: null,
		total_minor: subtotal,
	};
	if (tax.mode !== "added") return ok({ ...base, tax_status: tax.mode });
	const rate = tax.rate_bps;
	if (
		rate === undefined ||
		!Number.isSafeInteger(rate) ||
		rate < 0 ||
		rate > BPS_DENOMINATOR
	)
		return fail("invalid_tax", "An added tax needs a configured rate.");
	const amount = bpsOfRoundHalfUp(taxable, rate);
	const total = amount === null ? null : addCents(subtotal, amount);
	return amount === null || total === null
		? fail("amount_overflow", "The total is too large to compute.")
		: ok({
				...base,
				tax_status: "added",
				tax_rate_bps: rate,
				tax_minor: amount,
				total_minor: total,
			});
}
