import { MAX_AMOUNT_MINOR_UNITS } from "./money_math.js";
import { formatMoneyForSpeech } from "./speech.js";

/*
 * The trip fee of a service zone (lane leadintake, D-187): the one place that decides whether a
 * trip fee may be stated and in which words. It is stated only when the zone's configuration
 * carries one, in whole minor units with a currency; anything else is not stated (fail closed).
 * Tax is said only as the configured tax mode says it; an unknown mode says nothing about tax.
 */

export type TripFee =
	| {
			readonly status: "stated";
			readonly amount_cents: number;
			readonly currency: string;
			readonly tax: "added" | "included" | "unknown";
			readonly words: string;
	  }
	| { readonly status: "not_stated" };

export function tripFeeFor(
	configured:
		| { readonly amount_cents: number; readonly currency: string }
		| undefined,
	pricing: {
		readonly tax: { readonly mode: "unknown" | "included" | "added" };
	},
	business_currency?: string | undefined,
): TripFee {
	if (configured === undefined) return { status: "not_stated" };
	const { amount_cents, currency } = configured;
	if (
		!Number.isSafeInteger(amount_cents) ||
		amount_cents < 0 ||
		amount_cents > MAX_AMOUNT_MINOR_UNITS ||
		!/^[A-Z]{3}$/.test(currency) ||
		(business_currency !== undefined && business_currency !== currency)
	)
		return { status: "not_stated" };
	const tax = pricing.tax.mode;
	const words =
		amount_cents === 0
			? "There is no trip fee for that area."
			: `A trip fee of ${formatMoneyForSpeech(amount_cents, currency)} applies for that area${
					tax === "added"
						? ", plus tax"
						: tax === "included"
							? ", tax included"
							: ""
				}.`;
	return { status: "stated", amount_cents, currency, tax, words };
}
