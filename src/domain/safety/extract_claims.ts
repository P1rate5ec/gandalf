import type { SpokenClaim } from "./claim_types.js";
import { extractMoneyClaims } from "./money_claims.js";
import { normalizeSpokenText } from "./normalize_text.js";
import { extractPercentClaims } from "./percent_claims.js";

/**
 * Money and percentage claims in assistant text, in order of appearance. The text is
 * first put in normal form (normalizeSpokenText); `raw`, `start` and `end` refer to the
 * NORMALISED text. Here money needs a currency symbol, code or word and a percentage a
 * percent word or sign; bare numbers in a price context are R-11b claims found by the
 * guard (bare_numbers.ts), because they depend on the sentence.
 */
export function extractMoneyAndPercentClaims(text: string): SpokenClaim[] {
	const normalized = normalizeSpokenText(text);
	return [
		...extractMoneyClaims(normalized),
		...extractPercentClaims(normalized),
	].sort((a, b) => a.start - b.start);
}
