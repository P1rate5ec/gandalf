import type { SpokenClaim } from "./claim_types.js";
import { extractMoneyClaims } from "./money_claims.js";
import { extractPercentClaims } from "./percent_claims.js";

/**
 * Money and percentage claims in assistant text, in order of appearance. Plain numbers
 * (phone digits, times, dates, quantities, addresses, years) are not claims: money
 * needs a currency symbol or word, a percentage needs a percent word or sign.
 */
export function extractMoneyAndPercentClaims(text: string): SpokenClaim[] {
	return [...extractMoneyClaims(text), ...extractPercentClaims(text)].sort(
		(a, b) => a.start - b.start,
	);
}
