import { stablePayloadHash } from "../domain/confirmation/index.js";
import {
	type CatalogIssue,
	type CatalogProduct,
	type NegotiationPolicy,
	validatePolicyAgainstCatalog,
} from "../domain/pricing/index.js";

const DEFAULT_MAX_ENTRIES = 16;

/**
 * In-process memo of the policy catalog check, so the full enumeration runs once per
 * (policy content, catalog content). The key is the content hash of the policy plus the
 * content hash of the catalog's [sku, category, list_price_cents], sorted by sku, so any
 * change to either (a new policy version, a price change, a product added, deactivated
 * or recategorised) is a different key. Bounded; the oldest entry goes first. No time
 * expiry; a restart empties it. The caller still reads the catalog on every evaluation.
 */
export class PolicyCheckCache {
	private readonly maxEntries: number;
	private readonly entries = new Map<string, readonly CatalogIssue[]>();
	private hits = 0;
	private misses = 0;

	constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
		if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
			throw new RangeError("maxEntries must be a positive integer");
		}
		this.maxEntries = maxEntries;
	}

	issues(
		policy: NegotiationPolicy,
		catalog: readonly CatalogProduct[],
		check: typeof validatePolicyAgainstCatalog = validatePolicyAgainstCatalog,
	): CatalogIssue[] {
		const sorted = [...catalog].sort((a, b) =>
			a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0,
		);
		const key = `${stablePayloadHash(policy)}:${stablePayloadHash(
			sorted.map((p) => [p.sku, p.category, p.list_price_cents]),
		)}`;
		const cached = this.entries.get(key);
		if (cached !== undefined) {
			this.hits += 1;
			return [...cached];
		}
		this.misses += 1;
		const result = check(policy, sorted);
		if (this.entries.size >= this.maxEntries) {
			const oldest = this.entries.keys().next();
			if (!oldest.done) this.entries.delete(oldest.value);
		}
		this.entries.set(key, result);
		return [...result];
	}

	get stats(): { hits: number; misses: number; size: number } {
		return {
			hits: this.hits,
			misses: this.misses,
			size: this.entries.size,
		};
	}
}

export const policyCheckCache = new PolicyCheckCache();
