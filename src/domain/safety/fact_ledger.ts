import { extractMoneyAndPercentClaims } from "./extract_claims.js";

const MAX_WALK_DEPTH = 24;
const CENTS_ARRAY_KEYS = new Set(["allowed_amounts_cents", "facts"]);
const BPS_ARRAY_KEYS = new Set(["allowed_percent_bps"]);

function normalizeTerm(term: string): string {
	return term.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Per-call ledger of amounts the assistant may speak: tool results, deterministic
 * code, and the caller's own words. Mutable on purpose (one ledger per call); holds
 * no I/O. Non-integer or unsafe inputs are ignored, never rounded into existence.
 */
export class FactLedger {
	private readonly cents = new Set<number>();
	private readonly bps = new Set<number>();
	private readonly terms = new Set<string>();

	addCents(amount_cents: number): void {
		if (Number.isSafeInteger(amount_cents))
			this.cents.add(Math.abs(amount_cents));
	}

	addPercentBps(bps: number): void {
		if (Number.isSafeInteger(bps)) this.bps.add(Math.abs(bps));
	}

	/** Amounts the caller said may be repeated back. Commercial terms are never granted this way. */
	addFromCallerText(text: string): void {
		for (const claim of extractMoneyAndPercentClaims(text)) {
			if (claim.kind === "money" && claim.amount_cents !== null) {
				this.addCents(claim.amount_cents);
			}
			if (claim.kind === "percent" && claim.bps !== null) {
				this.addPercentBps(claim.bps);
			}
		}
	}

	/**
	 * Walk a tool result: numeric fields whose key ends in _cents are money, _bps are
	 * percentages; arrays named allowed_amounts_cents / facts are money and
	 * allowed_percent_bps are percentages.
	 */
	addFromToolResult(json: unknown): void {
		this.walk(json, new Set<object>(), 0);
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
			}
			this.walk(child, seen, depth + 1);
		}
	}
}
