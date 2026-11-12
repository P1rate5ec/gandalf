import { findCommercialTerms } from "./commercial_terms.js";
import { extractMoneyAndPercentClaims } from "./extract_claims.js";
import type { FactLedger } from "./fact_ledger.js";

/** Spoken instead of a blocked sentence. Contains no figure and promises nothing. */
export const SAFE_REPLACEMENT_LINE =
	"I don't have a confirmed figure for that right now, so I'll have the team follow up with you.";

export type ClaimViolation =
	| { kind: "money"; raw: string; amount_cents?: number }
	| { kind: "percent"; raw: string; bps?: number }
	| { kind: "commercial_term"; raw: string; term: string };

export type GuardResult =
	| { ok: true }
	| { ok: false; violations: ClaimViolation[] };

/**
 * Every money amount must equal a ledger amount exactly, every percentage a ledger
 * basis-point value, and every commercial term must have been granted. Runs per
 * emitted sentence. Violations are listed in order of appearance.
 */
export function guardSpokenClaims(
	text: string,
	ledger: FactLedger,
): GuardResult {
	const found: { start: number; violation: ClaimViolation }[] = [];
	for (const claim of extractMoneyAndPercentClaims(text)) {
		if (claim.kind === "money") {
			if (claim.amount_cents === null || !ledger.hasCents(claim.amount_cents)) {
				found.push({
					start: claim.start,
					violation:
						claim.amount_cents === null
							? { kind: "money", raw: claim.raw }
							: {
									kind: "money",
									raw: claim.raw,
									amount_cents: claim.amount_cents,
								},
				});
			}
		} else if (claim.bps === null || !ledger.hasBps(claim.bps)) {
			found.push({
				start: claim.start,
				violation:
					claim.bps === null
						? { kind: "percent", raw: claim.raw }
						: { kind: "percent", raw: claim.raw, bps: claim.bps },
			});
		}
	}
	for (const match of findCommercialTerms(text)) {
		if (ledger.hasTerm(match.term) || ledger.hasTerm(match.base_term)) continue;
		found.push({
			start: match.start,
			violation: { kind: "commercial_term", raw: match.raw, term: match.term },
		});
	}
	if (found.length === 0) return { ok: true };
	found.sort((a, b) => a.start - b.start);
	return { ok: false, violations: found.map((item) => item.violation) };
}
