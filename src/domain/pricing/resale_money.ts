import {
	addCents,
	BPS_DENOMINATOR,
	bpsOfRoundHalfUp,
	isCents,
	isQuantity,
	multiplyCents,
} from "./money_math.js";

/** One unit's share of a total for several, rounded down to a whole minor unit. */
export function unitOfTotal(
	total_cents: number,
	quantity: number,
): number | null {
	return isCents(total_cents) && isQuantity(quantity)
		? Math.floor(total_cents / quantity)
		: null;
}

export interface SaleMoney {
	readonly subtotal_minor: number;
	readonly tax_mode: "unknown" | "included" | "added";
	readonly tax_rate_bps: number | null;
	readonly tax_minor: number | null;
	/** Null when tax is unknown: a total is never guessed. */
	readonly total_minor: number | null;
	/** Without tax; null when the tax in it is not known. */
	readonly net_minor: number | null;
}

/** The money of a sale at the owner's price, under the configured tax. Null: out of range. */
export function computeSale(input: {
	readonly quantity: number;
	readonly unit_price_minor: number;
	readonly tax: {
		readonly mode: "unknown" | "included" | "added";
		readonly rate_bps?: number | undefined;
	};
}): SaleMoney | null {
	if (!isQuantity(input.quantity) || !isCents(input.unit_price_minor))
		return null;
	const subtotal = multiplyCents(input.unit_price_minor, input.quantity);
	if (subtotal === null) return null;
	const { mode, rate_bps } = input.tax;
	const base = {
		subtotal_minor: subtotal,
		tax_mode: mode,
		tax_rate_bps: mode === "unknown" ? null : (rate_bps ?? null),
	};
	if (mode === "unknown")
		return { ...base, tax_minor: null, total_minor: null, net_minor: null };
	if (mode === "added") {
		if (rate_bps === undefined) return null;
		const tax = bpsOfRoundHalfUp(subtotal, rate_bps);
		const total = tax === null ? null : addCents(subtotal, tax);
		return total === null
			? null
			: { ...base, tax_minor: tax, total_minor: total, net_minor: subtotal };
	}
	if (rate_bps === undefined)
		return { ...base, tax_minor: null, total_minor: subtotal, net_minor: null };
	const part = BigInt(BPS_DENOMINATOR + rate_bps);
	const tax = Number(
		(BigInt(subtotal) * BigInt(rate_bps) * 2n + part) / (part * 2n),
	);
	return {
		...base,
		tax_minor: tax,
		total_minor: subtotal,
		net_minor: subtotal - tax,
	};
}

/** What is left of a net amount after its cost; null when either is not known. */
export function marginOf(
	net_minor: number | null,
	cost_minor: number | null,
): number | null {
	return net_minor === null || cost_minor === null
		? null
		: net_minor - cost_minor;
}

export interface MonthMoney {
	readonly month: string;
	readonly sales: number;
	/** Sales whose margin is known, and what they left before any return. */
	readonly known: number;
	readonly margin_minor: number;
	/** What the owner gave back in the month; not taken off the margin. */
	readonly returns: number;
	readonly refunded_minor: number;
}

/** Sales and returns of one currency by month, newest first. Unknown margins are counted, not guessed. */
export function monthMoney(
	sales: readonly {
		readonly month: string;
		readonly net_minor: number | null;
		readonly cost_minor: number | null;
	}[],
	returns: readonly { readonly month: string; readonly refund_minor: number }[],
): MonthMoney[] {
	const months = [
		...new Set([...sales, ...returns].map((row) => row.month)),
	].sort((a, b) => (a < b ? 1 : -1));
	return months.map((month) => {
		const sold = sales.filter((row) => row.month === month);
		const margins = sold
			.map((row) => marginOf(row.net_minor, row.cost_minor))
			.filter((n) => n !== null);
		const back = returns.filter((row) => row.month === month);
		return {
			month,
			sales: sold.length,
			known: margins.length,
			margin_minor: margins.reduce((a, b) => a + b, 0),
			returns: back.length,
			refunded_minor: back.reduce((a, row) => a + row.refund_minor, 0),
		};
	});
}
