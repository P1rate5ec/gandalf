import { findCommercialTerms, freeSubjects } from "./commercial_terms.js";
import { extractMoneyAndPercentClaims } from "./extract_claims.js";
import { normalizeSpokenText } from "./normalize_text.js";

const MAX_WALK_DEPTH = 24;
const CENTS_ARRAY_KEYS = new Set(["allowed_amounts_cents", "facts"]);
const BPS_ARRAY_KEYS = new Set(["allowed_percent_bps"]);

/** td-fix F-1: a figure or a condition in a configured fact's sentence: it grants no term. */
const CONDITIONAL =
	/\d|\b(?:if|when|whenever|over|above|under|below|with|only|minimum|orders?|unless|except|after|before|until|first|within|per)\b/i;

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
	private readonly quantities = new Set<number>();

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
	 * never granted this way.
	 */
	addFromCallerText(text: string): void {
		for (const claim of extractMoneyAndPercentClaims(text)) {
			if (claim.kind === "money" && claim.amount_cents !== null) {
				if (Number.isSafeInteger(claim.amount_cents))
					this.callerCents.add(Math.abs(claim.amount_cents));
			}
			if (claim.kind === "percent" && claim.bps !== null) {
				if (Number.isSafeInteger(claim.bps))
					this.callerBps.add(Math.abs(claim.bps));
			}
		}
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
	 * grants the "free" terms it states, tied to their subjects: "Estimate visits are free."
	 * grants "free estimate" and "free visit", never a bare "free" (so "free delivery" stays
	 * blocked). Only a plain statement grants: a sentence with a figure or a condition ("Delivery
	 * is free over $500", "free if you order today") grants nothing, so the condition cannot be
	 * dropped. No other term and no figure is granted this way.
	 */
	allowTermsOfConfiguredFact(fact: string): void {
		for (const sentence of normalizeSpokenText(fact).split(/(?<=[.!?])\s+/)) {
			if (CONDITIONAL.test(sentence)) continue;
			for (const match of findCommercialTerms(sentence))
				for (const subject of freeSubjects(sentence, match))
					this.allowTerm(`free ${subject}`);
		}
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
