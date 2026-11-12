import { findCommercialTerms } from "./commercial_terms.js";
import { extractMoneyAndPercentClaims } from "./extract_claims.js";
import type { FactLedger } from "./fact_ledger.js";

/** Spoken instead of a blocked sentence. Contains no figure and promises nothing. */
export const SAFE_REPLACEMENT_LINE =
	"I don't have a confirmed figure for that right now, so I'll have the team follow up with you.";

/**
 * R-11a. A sentence that contains one of these phrases attributes the figures in it
 * to the caller, so a caller-stated (not tool-backed) amount or percentage may be
 * spoken there. Case-insensitive; apostrophes are normalised to ' before matching.
 * Narrow on purpose: add a phrase only with a test.
 */
export const CALLER_ATTRIBUTION_PATTERNS: readonly RegExp[] = [
	/\byou said\b/i,
	/\byou mentioned\b/i,
	/\byou offered\b/i,
	/\byou're offering\b/i,
	/\byou are offering\b/i,
	/\byour offer\b/i,
	/\byour budget\b/i,
	/\byou quoted\b/i,
	/\byou were quoted\b/i,
	/\byou'd like to pay\b/i,
	/\byou want to pay\b/i,
	/\byou asked for\b/i,
	/\byou proposed\b/i,
	/\bas you said\b/i,
];

export function sentenceAttributesToCaller(sentence: string): boolean {
	const normalized = sentence.replace(/[\u2018\u2019]/g, "'");
	return CALLER_ATTRIBUTION_PATTERNS.some((pattern) =>
		pattern.test(normalized),
	);
}

export type ClaimViolation =
	| {
			kind: "unattributed_caller_amount";
			raw: string;
			amount_cents?: number;
			bps?: number;
	  }
	| { kind: "money"; raw: string; amount_cents?: number }
	| { kind: "percent"; raw: string; bps?: number }
	| { kind: "commercial_term"; raw: string; term: string };

export type GuardResult =
	| { ok: true }
	| { ok: false; violations: ClaimViolation[] };

/**
 * Every money amount must equal a tool-backed ledger amount exactly (or a caller-stated
 * one inside a sentence that attributes it to the caller, R-11a), every percentage a
 * ledger basis-point value likewise, and every commercial term must have been granted.
 * Runs per emitted sentence. Violations are listed in order of appearance.
 */
export function guardSpokenClaims(
	text: string,
	ledger: FactLedger,
): GuardResult {
	const found: { start: number; violation: ClaimViolation }[] = [];
	const attributed = sentenceAttributesToCaller(text);
	for (const claim of extractMoneyAndPercentClaims(text)) {
		if (claim.kind === "money") {
			const cents = claim.amount_cents;
			if (cents !== null && ledger.hasCents(cents)) continue;
			let violation: ClaimViolation;
			if (cents === null) violation = { kind: "money", raw: claim.raw };
			else if (ledger.hasCallerCents(cents)) {
				if (attributed) continue;
				violation = {
					kind: "unattributed_caller_amount",
					raw: claim.raw,
					amount_cents: cents,
				};
			} else violation = { kind: "money", raw: claim.raw, amount_cents: cents };
			found.push({ start: claim.start, violation });
		} else {
			const bps = claim.bps;
			if (bps !== null && ledger.hasBps(bps)) continue;
			let violation: ClaimViolation;
			if (bps === null) violation = { kind: "percent", raw: claim.raw };
			else if (ledger.hasCallerBps(bps)) {
				if (attributed) continue;
				violation = { kind: "unattributed_caller_amount", raw: claim.raw, bps };
			} else violation = { kind: "percent", raw: claim.raw, bps };
			found.push({ start: claim.start, violation });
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
