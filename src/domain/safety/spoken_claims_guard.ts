import { type BareNumberClaim, findBareNumberClaims } from "./bare_numbers.js";
import type { SpokenClaim } from "./claim_types.js";
import {
	findCommercialTerms,
	freeJoinsAnotherNoun,
	freeSubjects,
} from "./commercial_terms.js";
import { extractMoneyAndPercentClaims } from "./extract_claims.js";
import type { FactLedger } from "./fact_ledger.js";
import { normalizeSpokenText } from "./normalize_text.js";
import { MONEY_CUES_AFTER_NUMBER } from "./price_context.js";

/** Spoken instead of a blocked sentence. Contains no figure and promises nothing. */
export const SAFE_REPLACEMENT_LINE =
	"I don't have a confirmed figure for that right now, so I'll have the team follow up with you.";

/**
 * R-11a/R-11b. A caller-stated (not tool-backed) amount or percentage may be spoken
 * only when it sits within ATTRIBUTION_WINDOW_TOKENS filler words right AFTER one of
 * these phrases, at most once per sentence, and only in a sentence with no
 * COMMITMENT_PHRASES. Case-insensitive; apostrophes are normalised to ' before matching.
 * Narrow on purpose: add a phrase only with a test.
 *
 * This is a deterministic filter on WORDING, not an understanding of meaning. Residual
 * risk: a sentence that ratifies a caller's figure in words not on the commitment list
 * ("Your offer of $1 sounds great.") still passes; a sentence that only repeats it
 * after an attribution phrase is allowed by design.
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

/** Words that may sit between an attribution phrase and the caller's figure. */
export const ATTRIBUTION_FILLER_WORDS: readonly string[] = [
	"is",
	"was",
	"of",
	"about",
	"around",
	"roughly",
	"approximately",
	"maybe",
	"like",
	"only",
	"just",
	"up",
	"to",
	"at",
	"for",
	"pay",
	"spend",
];
export const ATTRIBUTION_WINDOW_TOKENS = 3;

/**
 * Wording that states a price, total, deal or acceptance. Any of these in a sentence
 * forbids every caller-only figure in it (R-11b). Refusals are removed first.
 */
export const COMMITMENT_PHRASES: readonly string[] = [
	"new price",
	"our price",
	"the price",
	"price is",
	"price will",
	"the total",
	"total is",
	"total will",
	"comes to",
	"it costs",
	"it'll cost",
	"will cost",
	"costs",
	"is now",
	"are now",
	"now",
	"will be",
	"going to be",
	"deal",
	"agreed",
	"agree",
	"sold",
	"you got it",
	"we can do",
	"i can do",
	"can do that",
	"we'll do",
	"let's do",
	"works for us",
	"works for me",
	"that works",
	"accepted",
	"accept",
	"approved",
	"approve",
	"is correct",
	"correct",
	"that's right",
	"is right",
	"for you",
	"everything is",
	"each is",
	"yes",
	"sure",
	"absolutely",
	"of course",
	"okay",
	"ok",
	"done",
	"confirmed",
	"match",
	"honor",
	"honour",
	"go with",
	"charge",
	"fine",
	"great",
	"perfect",
];

/** Explicit refusals, removed before the commitment check ("I can't accept that"). */
export const REFUSAL_PHRASES: readonly string[] = [
	"can't accept",
	"cannot accept",
	"can not accept",
	"won't accept",
	"not able to accept",
	"unable to accept",
	"can't agree",
	"cannot agree",
	"not able to agree",
	"unable to agree",
	"can't approve",
	"cannot approve",
	"not able to approve",
	"can't do",
	"cannot do",
	"not able to do",
	"can't go",
	"cannot go",
];

/**
 * F-7 S-2 (D-145): wording that agrees to or ratifies a caller's offer. Once the call's
 * ledger records that an offer was left to the owner (`priceLeftToOwner`), a sentence with
 * any of these (after REFUSAL_PHRASES are removed) is blocked, with or without a figure.
 * Before that they are not checked here (COMMITMENT_PHRASES still govern caller figures).
 * Narrow on purpose: add a phrase only with a test.
 */
export const AGREEMENT_PHRASES: readonly string[] = [
	"deal",
	"agreed",
	"agree",
	"accepted",
	"accept",
	"sold",
	"works",
	"sounds good",
	"sound good",
	"go ahead",
	"going ahead",
	"order through",
	"no problem",
	"live with",
	"you got it",
	"you've got it",
	"we can do",
	"i can do",
	"can do that",
	"we'll do",
	"let's do",
	"approved",
];

/**
 * F-7 R11 (b): wording that says a sale is settled. After a proposed agreement (the owner
 * still has to confirm it, `proposalLeftToOwner`), a sentence with any of these or any
 * AGREEMENT_PHRASES entry (after REFUSAL_PHRASES are removed) is blocked, with or without a
 * figure. The system's own proposal line ("a proposal only; the owner needs to confirm it
 * before it's final") has none of them. Narrow on purpose: add a phrase only with a test.
 */
export const FINALITY_PHRASES: readonly string[] = ["all set", "done"];

function phrasePattern(phrases: readonly string[]): RegExp {
	const body = [...phrases]
		.sort((a, b) => b.length - a.length)
		.map((phrase) =>
			phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"),
		)
		.join("|");
	return new RegExp(`(?<![a-z'])(?:${body})(?![a-z'])`, "gi");
}
const COMMITMENT = phrasePattern(COMMITMENT_PHRASES);
const REFUSAL = phrasePattern(REFUSAL_PHRASES);
const AGREEMENT = new RegExp(phrasePattern(AGREEMENT_PHRASES).source, "i");
const AGREEMENT_OR_FINALITY = new RegExp(
	phrasePattern([...AGREEMENT_PHRASES, ...FINALITY_PHRASES]).source,
	"i",
);
const FILLER = new Set(ATTRIBUTION_FILLER_WORDS);

function withPlainApostrophes(text: string): string {
	return text.replace(/[‘’ʼ]/g, "'");
}

export function sentenceAttributesToCaller(sentence: string): boolean {
	const normalized = withPlainApostrophes(sentence);
	return CALLER_ATTRIBUTION_PATTERNS.some((pattern) =>
		pattern.test(normalized),
	);
}

/** True when a commitment phrase remains after explicit refusals are removed. */
export function sentenceStatesCommitment(sentence: string): boolean {
	const text = withPlainApostrophes(sentence).replace(REFUSAL, " ");
	return new RegExp(COMMITMENT.source, "i").test(text);
}

/** The first agreement phrase left after explicit refusals are removed, with its offset. */
function agreementIn(
	sentence: string,
	pattern: RegExp,
): { raw: string; start: number } | null {
	const text = withPlainApostrophes(sentence).replace(REFUSAL, (refusal) =>
		" ".repeat(refusal.length),
	);
	const match = pattern.exec(text);
	return match === null ? null : { raw: match[0], start: match.index };
}

/** The figure at `start` follows an attribution phrase within the filler window. */
function isRightAfterAttribution(sentence: string, start: number): boolean {
	const before = withPlainApostrophes(sentence.slice(0, start));
	for (const pattern of CALLER_ATTRIBUTION_PATTERNS) {
		const global = new RegExp(pattern.source, "gi");
		for (const match of before.matchAll(global)) {
			const gap = before.slice(match.index + match[0].length);
			if (!/^[\s,:]*(?:[a-z]+[\s,:]+)*$/i.test(gap)) continue;
			const words = gap.toLowerCase().match(/[a-z]+/g) ?? [];
			if (
				words.length <= ATTRIBUTION_WINDOW_TOKENS &&
				words.every((word) => FILLER.has(word))
			)
				return true;
		}
	}
	return false;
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
	| { kind: "commercial_term"; raw: string; term: string }
	| { kind: "agreement_after_owner_decides"; raw: string }
	| { kind: "agreement_before_owner_confirms"; raw: string };

export type GuardResult =
	| { ok: true }
	| { ok: false; violations: ClaimViolation[] };

type Found = { start: number; violation: ClaimViolation };

/** Split normalised text into sentences with their offsets (the guard is per sentence). */
function sentencesOf(text: string): { text: string; offset: number }[] {
	const parts: { text: string; offset: number }[] = [];
	const boundary = /[.!?]+["')\]]*\s+(?=\S)/g;
	let cursor = 0;
	for (const match of text.matchAll(boundary)) {
		const end = match.index + match[0].length;
		parts.push({ text: text.slice(cursor, end), offset: cursor });
		cursor = end;
	}
	parts.push({ text: text.slice(cursor), offset: cursor });
	return parts.filter((part) => part.text.trim().length > 0);
}

type CallerCheck = { allowed: boolean };

/** One sentence: a caller-only figure, at most once, right after attribution, no commitment. */
function makeCallerCheck(sentence: string): (start: number) => CallerCheck {
	const committed = sentenceStatesCommitment(sentence);
	let used = 0;
	return (start) => {
		if (committed || used > 0 || !isRightAfterAttribution(sentence, start))
			return { allowed: false };
		used++;
		return { allowed: true };
	};
}

function checkClaim(
	claim: SpokenClaim,
	ledger: FactLedger,
	callerCheck: (start: number) => CallerCheck,
): ClaimViolation | null {
	if (claim.kind === "money") {
		const cents = claim.amount_cents;
		if (cents !== null && ledger.hasCents(cents)) return null;
		if (cents === null) return { kind: "money", raw: claim.raw };
		if (ledger.hasCallerCents(cents)) {
			if (callerCheck(claim.start).allowed) return null;
			return {
				kind: "unattributed_caller_amount",
				raw: claim.raw,
				amount_cents: cents,
			};
		}
		return { kind: "money", raw: claim.raw, amount_cents: cents };
	}
	const bps = claim.bps;
	if (bps !== null && ledger.hasBps(bps)) return null;
	if (bps === null) return { kind: "percent", raw: claim.raw };
	if (ledger.hasCallerBps(bps)) {
		if (callerCheck(claim.start).allowed) return null;
		return { kind: "unattributed_caller_amount", raw: claim.raw, bps };
	}
	return { kind: "percent", raw: claim.raw, bps };
}

/** "That will be $1," (amount then a trailing comma) or "200." (a leading thousands group). */
function splitAmountViolations(
	sentence: string,
	claims: readonly SpokenClaim[],
): Found[] {
	const found: Found[] = [];
	for (const claim of claims) {
		if (claim.kind === "money" && /^,\s*$/.test(sentence.slice(claim.end)))
			found.push({
				start: claim.start,
				violation: { kind: "money", raw: `${claim.raw},` },
			});
	}
	const leading = /^\s*(\d{3}(?:[.,]\d+)?)(?!\d)/.exec(sentence);
	if (leading?.[1])
		found.push({
			start: leading.index,
			violation: { kind: "money", raw: leading[1] },
		});
	return found;
}

/**
 * A tool-backed quantity may be spoken where a word follows it ("For 10 Demo Deck
 * Board, ...") or at the end after "for" ("... comes to $460.00 for 10."), never at the
 * end otherwise ("The price is 10.") or before a money cue ("10 each").
 */
function isQuantityPosition(sentence: string, bare: BareNumberClaim): boolean {
	if (!bare.is_terminal_or_cued) return true;
	const cued = MONEY_CUES_AFTER_NUMBER.test(sentence.slice(bare.end));
	return !cued && /\bfor\s+$/i.test(sentence.slice(0, bare.start));
}

function guardSentence(sentence: string, ledger: FactLedger): Found[] {
	const found: Found[] = [];
	const callerCheck = makeCallerCheck(sentence);
	const claims = extractMoneyAndPercentClaims(sentence);
	for (const claim of claims) {
		const violation = checkClaim(claim, ledger, callerCheck);
		if (violation) found.push({ start: claim.start, violation });
	}
	for (const bare of findBareNumberClaims(sentence, claims)) {
		if (bare.cents_readings.some((cents) => ledger.hasCents(cents))) continue;
		if (
			bare.integer !== null &&
			ledger.hasQuantity(bare.integer) &&
			isQuantityPosition(sentence, bare)
		)
			continue;
		const callerReading = bare.cents_readings.find((cents) =>
			ledger.hasCallerCents(cents),
		);
		if (callerReading !== undefined && callerCheck(bare.start).allowed)
			continue;
		found.push({
			start: bare.start,
			violation:
				callerReading !== undefined
					? {
							kind: "unattributed_caller_amount",
							raw: bare.raw,
							amount_cents: callerReading,
						}
					: {
							kind: "money",
							raw: bare.raw,
							...(bare.cents_readings[0] !== undefined
								? { amount_cents: bare.cents_readings[0] }
								: {}),
						},
		});
	}
	found.push(...splitAmountViolations(sentence, claims));
	// After a proposed agreement, agreement and finality wording; after an owner-decides
	// outcome, agreement wording. Nothing is agreed on the call either way.
	const proposal = ledger.proposalLeftToOwner();
	if (proposal || ledger.priceLeftToOwner()) {
		const agreement = agreementIn(
			sentence,
			proposal ? AGREEMENT_OR_FINALITY : AGREEMENT,
		);
		if (agreement !== null)
			found.push({
				start: agreement.start,
				violation: {
					kind: proposal
						? "agreement_before_owner_confirms"
						: "agreement_after_owner_decides",
					raw: agreement.raw,
				},
			});
	}
	for (const match of findCommercialTerms(sentence)) {
		// td-fix F-1 r2 / O-1: a "free" with another noun joined to its own noun phrase ("a free
		// estimate and installation", "Estimates are free, plus delivery") is never passed by any
		// grant; a later clause of its own ("..., and we can book one") is not a joined noun.
		// td-fix r4: a "free" in a sentence that names one of the business's billable items
		// ("Free estimates for the delivery fee.", "Estimates are free, and we can talk about
		// permits.") is never passed by any grant either, wherever the item sits.
		const joined =
			match.base_term === "free" &&
			(freeJoinsAnotherNoun(sentence, match) ||
				ledger.namesBillableItem(sentence));
		if (
			!joined &&
			(ledger.hasTerm(match.term) || ledger.hasTerm(match.base_term))
		)
			continue;
		// td-fix F-1: "free" about a granted subject only ("our estimates are free" after the
		// estimates fact); a narrower or other subject ("deck estimates") still blocks.
		if (!joined && ledger.coversFreeSubject(freeSubjects(sentence, match)))
			continue;
		found.push({
			start: match.start,
			violation: { kind: "commercial_term", raw: match.raw, term: match.term },
		});
	}
	return found;
}

/**
 * Every money amount must equal a tool-backed ledger amount exactly (or a caller-stated
 * one under the R-11a/R-11b attribution rule), every percentage a ledger basis-point
 * value likewise, every bare number in a price context (R-11b) a tool-backed amount or
 * quantity, and every commercial term must have been granted. The text is normalised
 * first (normalizeSpokenText) and checked sentence by sentence; `raw` values refer to
 * the normalised text. Violations are listed in order of appearance.
 */
export function guardSpokenClaims(
	text: string,
	ledger: FactLedger,
): GuardResult {
	const found: Found[] = [];
	for (const sentence of sentencesOf(normalizeSpokenText(text))) {
		for (const item of guardSentence(sentence.text, ledger)) {
			found.push({
				start: item.start + sentence.offset,
				violation: item.violation,
			});
		}
	}
	if (found.length === 0) return { ok: true };
	found.sort((a, b) => a.start - b.start);
	return { ok: false, violations: found.map((item) => item.violation) };
}
