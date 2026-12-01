import { freeSubjectOfFact, itemWords } from "./commercial_terms.js";
import { findCallerBareFigures } from "./caller_bare_figures.js";
import { extractMoneyAndPercentClaims } from "./extract_claims.js";
import { normalizeSpokenText } from "./normalize_text.js";

const MAX_WALK_DEPTH = 24;
const CENTS_ARRAY_KEYS = new Set(["allowed_amounts_cents", "facts"]);
const BPS_ARRAY_KEYS = new Set(["allowed_percent_bps"]);

/**
 * td-fix F-1: a figure, a condition or scope, or a negation anywhere in a configured fact: the
 * fact grants no term at all (a later "This applies only in the GTA." or "This is no longer
 * offered." must not be dropped by repeating an earlier sentence on its own). Biased toward
 * granting nothing.
 */
const CONDITIONAL =
	/\d|\b(?:if|when|whenever|once|unless|except|provided|providing|as long as|subject to|depend(?:s|ing)?|appl(?:y|ies)|valid|eligible|qualif(?:y|ies|ying)|limited|promotion|promo|over|above|under|below|with|only|minimum|maximum|orders?|after|before|until|during|first|within|per|for new|some|certain|select)\b/i;
const NEGATION =
	/n't\b|n’t\b|\b(?:not|no|never|none|nobody|nothing|neither|nor|longer|unavailable|cannot|without|discontinued|stopped|ended)\b/i;

function normalizeTerm(term: string): string {
	return term.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Per-call ledger of amounts the assistant may speak, in two classes (R-11a):
 * tool-backed (tool results and deterministic code; speakable freely) and
 * caller-stated (from addFromCallerText; speakable only when the same sentence
 * attributes them to the caller, see spoken_claims_guard). Mutable on purpose (one ledger per call); holds
 * no I/O. Non-integer or unsafe inputs are ignored, never rounded into existence.
 */
export class FactLedger {
	private readonly cents = new Set<number>();
	private readonly bps = new Set<number>();
	private readonly callerCents = new Set<number>();
	private readonly callerBps = new Set<number>();
	private readonly terms = new Set<string>();
	/** td-fix F-1: subject phrases a configured fact says are free (singular words, spaced). */
	private readonly freeSubjects = new Set<string>();
	private readonly quantities = new Set<number>();
	/** td-fix r4: the business file's billable items (item words, spaced; billableItemsOf). */
	private readonly billableItems = new Set<string>();
	private priceWithOwner = false;
	private proposalWithOwner = false;

	/**
	 * F-7 S-2 (D-145): an offer on this call was left to the owner (owner decides, negotiation
	 * off, escalated or stopped). From then on the guard blocks agreement wording
	 * (AGREEMENT_PHRASES), with or without a figure. Set by `evaluate_offer`; never cleared.
	 */
	notePriceLeftToOwner(): void {
		this.priceWithOwner = true;
	}

	priceLeftToOwner(): boolean {
		return this.priceWithOwner;
	}

	/**
	 * F-7 R11 (b): an offer on this call became a proposed agreement the owner must confirm.
	 * Nothing is agreed yet, so from then on the guard blocks agreement wording
	 * (AGREEMENT_PHRASES) and finality wording (FINALITY_PHRASES). Set by `evaluate_offer`;
	 * never cleared.
	 */
	noteProposalLeftToOwner(): void {
		this.proposalWithOwner = true;
	}

	proposalLeftToOwner(): boolean {
		return this.proposalWithOwner;
	}

	addCents(amount_cents: number): void {
		if (Number.isSafeInteger(amount_cents))
			this.cents.add(Math.abs(amount_cents));
	}

	addPercentBps(bps: number): void {
		if (Number.isSafeInteger(bps)) this.bps.add(Math.abs(bps));
	}

	/**
	 * Amounts the caller said. They go to the caller-stated class only: they may be
	 * repeated back as the caller's own figure, never as a price. Commercial terms are
	 * never granted this way. A bare number counts only in a haggling position (R11,
	 * caller_bare_figures.ts).
	 */
	addFromCallerText(text: string): void {
		const normalized = normalizeSpokenText(text);
		const claims = extractMoneyAndPercentClaims(normalized);
		for (const claim of claims) {
			if (claim.kind === "money" && claim.amount_cents !== null) {
				if (Number.isSafeInteger(claim.amount_cents))
					this.callerCents.add(Math.abs(claim.amount_cents));
			}
			if (claim.kind === "percent" && claim.bps !== null) {
				if (Number.isSafeInteger(claim.bps))
					this.callerBps.add(Math.abs(claim.bps));
			}
		}
		// F-7 R11 (a): a bare number in a haggling position ("twenty-five each", "how about
		// 25?", "32 then") is the caller's figure too; quantities, dates and the like are not.
		for (const cents of findCallerBareFigures(normalized, claims))
			this.callerCents.add(cents);
	}

	/**
	 * Walk a tool result: numeric fields whose key ends in _cents are money, _bps are
	 * percentages, `quantity` / `*_quantity` are counts; arrays named allowed_amounts_cents / facts are money and
	 * allowed_percent_bps are percentages.
	 */
	addFromToolResult(json: unknown): void {
		this.walk(json, new Set<object>(), 0);
	}

	/**
	 * A tool-backed count (R-11b). A bare integer equal to one may be spoken in a price
	 * sentence when a word follows it ("For 10 Demo Deck Board, the price is ..."), never
	 * at the end of a sentence or before a money cue ("It's 10.", "10 each").
	 */
	addQuantity(quantity: number): void {
		if (Number.isSafeInteger(quantity) && quantity >= 0)
			this.quantities.add(quantity);
	}

	hasQuantity(quantity: number): boolean {
		return this.quantities.has(quantity);
	}

	/**
	 * td-fix F-1: a fact from the business file (code passes it, never the model or the caller)
	 * grants the "free" subjects it states: only a plain "<subject> is/are free." sentence
	 * grants, and it grants its whole subject phrase ("Estimate visits are free." grants
	 * "estimate visit"; coversFreeSubject lets its leading words match, so "estimates" is
	 * covered but "visits" is not). Never a bare "free". A fact with a negation, a condition or
	 * scope, or a figure anywhere grants nothing, so the condition cannot be dropped. No other
	 * term and no figure is granted this way.
	 */
	allowTermsOfConfiguredFact(fact: string): void {
		const normalized = normalizeSpokenText(fact);
		if (CONDITIONAL.test(normalized) || NEGATION.test(normalized)) return;
		for (const sentence of normalized.split(/(?<=[.!?])\s+/)) {
			const subject = freeSubjectOfFact(sentence);
			if (subject !== null) this.freeSubjects.add(subject.join(" "));
		}
	}

	/**
	 * td-fix F-1 r2: "free" about `subject` (singular words, in order) is backed when it is a
	 * granted subject phrase or that phrase's leading words: "estimate" is covered by "estimate
	 * visit", but plain "estimate" is not covered by "small repair estimate".
	 */
	coversFreeSubject(subject: readonly string[]): boolean {
		if (subject.length === 0) return false;
		for (const granted of this.freeSubjects) {
			const words = granted.split(" ");
			if (
				subject.length <= words.length &&
				subject.every((word, index) => words[index] === word)
			)
				return true;
		}
		return false;
	}

	/**
	 * td-fix r4: the business file's billable items (billableItemsOf); code passes them with a
	 * configured fact, never the model or the caller. A sentence naming one of them is never
	 * passed by a "free" grant (namesBillableItem).
	 */
	addBillableItems(items: readonly string[]): void {
		for (const item of items) {
			const words = itemWords(item);
			if (words.length > 0) this.billableItems.add(words.join(" "));
		}
	}

	/**
	 * td-fix r4: true when `sentence` names a billable item anywhere ("Free estimates for the
	 * delivery fee.", "Delivery, estimates are all free."), unless every word of that item is
	 * part of a granted free subject (the estimates topic, when "Estimate visits are free.").
	 */
	namesBillableItem(sentence: string): boolean {
		const said = ` ${itemWords(sentence).join(" ")} `;
		const granted = new Set(
			[...this.freeSubjects].flatMap((subject) => subject.split(" ")),
		);
		for (const item of this.billableItems) {
			if (item.split(" ").every((word) => granted.has(word))) continue;
			if (said.includes(` ${item} `)) return true;
		}
		return false;
	}

	allowTerm(term: string): void {
		const normalized = normalizeTerm(term);
		if (normalized) this.terms.add(normalized);
	}

	hasCents(amount_cents: number): boolean {
		return this.cents.has(amount_cents);
	}

	hasBps(bps: number): boolean {
		return this.bps.has(bps);
	}

	/** Caller-stated only (a tool-backed amount is not reported here unless the caller also said it). */
	hasCallerCents(amount_cents: number): boolean {
		return this.callerCents.has(amount_cents);
	}

	hasCallerBps(bps: number): boolean {
		return this.callerBps.has(bps);
	}

	hasTerm(term: string): boolean {
		return this.terms.has(normalizeTerm(term));
	}

	snapshot(): { cents: number[]; bps: number[]; terms: string[] } {
		return {
			cents: [...this.cents].sort((a, b) => a - b),
			bps: [...this.bps].sort((a, b) => a - b),
			terms: [...this.terms].sort(),
		};
	}

	private addNumbers(value: unknown, add: (n: number) => void): void {
		if (typeof value === "number") add(value);
		else if (Array.isArray(value)) {
			for (const item of value) if (typeof item === "number") add(item);
		}
	}

	private walk(value: unknown, seen: Set<object>, depth: number): void {
		if (typeof value !== "object" || value === null) return;
		if (depth > MAX_WALK_DEPTH || seen.has(value)) return;
		seen.add(value);
		if (Array.isArray(value)) {
			for (const item of value) this.walk(item, seen, depth + 1);
			return;
		}
		for (const [key, child] of Object.entries(value)) {
			if (key.endsWith("_cents") || CENTS_ARRAY_KEYS.has(key)) {
				this.addNumbers(child, (n) => this.addCents(n));
			} else if (key.endsWith("_bps") || BPS_ARRAY_KEYS.has(key)) {
				this.addNumbers(child, (n) => this.addPercentBps(n));
			} else if (key === "quantity" || key.endsWith("_quantity")) {
				this.addNumbers(child, (n) => this.addQuantity(n));
			}
			this.walk(child, seen, depth + 1);
		}
	}
}
