/*
 * OWNER ONLY. Two request guards of the phone API (D-159, lane prodready, 2026-12-13):
 *
 * - The Host check (FL-161): a request is answered only when its Host header names this
 *   computer by one of the names the owner configured (PHONE_API_ALLOWED_HOSTS), the bind
 *   address, or a loopback name. A page that resolves its own name to this computer (DNS
 *   rebinding) is refused before anything else is read.
 * - Rate limits (FL-162): a token bucket per key, in this process's memory only. A restart
 *   starts every bucket full again; there is one phone API process, so one memory is enough.
 */

/** The names that always mean "this computer" when the server listens on loopback. */
export const LOOPBACK_HOSTS: readonly string[] = [
	"localhost",
	"127.0.0.1",
	"::1",
];

/**
 * The host name of a Host header, lower case, without its port; IPv6 without brackets.
 * Undefined when the header is missing or not a plain host[:port].
 */
export function hostOf(header: string | undefined): string | undefined {
	if (header === undefined || header.length === 0 || header.length > 260)
		return undefined;
	const v6 = /^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/.exec(header);
	if (v6 !== null) return v6[1]?.toLowerCase();
	const plain =
		/^([A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::(\d{1,5}))?$/.exec(
			header,
		);
	if (plain === null) return undefined;
	const name = plain[1]?.toLowerCase();
	// "a..b" is not a name.
	if (name === undefined || name.includes("..")) return undefined;
	return name;
}

/** A configured name, normalized as hostOf normalizes a header; undefined when it is not one. */
export function allowedHostName(name: string): string | undefined {
	const t = name.trim().toLowerCase();
	// An IPv6 literal, without brackets (as hostOf gives it).
	if (t.includes(":")) return /^[0-9a-f:.]+$/.test(t) ? t : undefined;
	return hostOf(t);
}

/** True when the request's Host header names one of the allowed hosts. Missing: false. */
export function hostAllowed(
	header: string | undefined,
	allowed: ReadonlySet<string>,
): boolean {
	const host = hostOf(header);
	return host !== undefined && allowed.has(host);
}

export interface BucketLimit {
	/** Requests allowed at once (the bucket's size). */
	readonly capacity: number;
	/** Requests given back per second. */
	readonly per_second: number;
}

export interface PhoneApiLimits {
	/** Each paired phone, by its device id: every signed-in route. */
	readonly device: BucketLimit;
	/** Each code `POST /pair` compares, by the caller's address (behind Tailscale serve: every caller as one). */
	readonly pair: BucketLimit;
	/** Requests whose token is missing or wrong, by the caller's address (answered 429, not 401). */
	readonly unpaired: BucketLimit;
}

/**
 * The defaults. A phone polls events every 5 s and a running question every 1 s; a screen
 * loads a few lists and photos at once. 120 at once and 4 a second covers that with room;
 * a phone that sends more is broken or not the owner's. Pairing is by hand: 10 at once,
 * one more every 6 s (the code lockout still counts wrong codes). A wrong token: 30 at once,
 * one more every 2 s.
 */
export const DEFAULT_LIMITS: PhoneApiLimits = {
	device: { capacity: 120, per_second: 4 },
	pair: { capacity: 10, per_second: 1 / 6 },
	unpaired: { capacity: 30, per_second: 0.5 },
};

export type Take =
	| { readonly ok: true }
	| { readonly ok: false; readonly retry_after_s: number };

/** Keys kept at most; past this, full buckets are dropped first, then the oldest. */
const MAX_KEYS = 10_000;

/** A token bucket per key. `now` is milliseconds from any fixed start (a clock or a test's). */
export class RateLimiter {
	private readonly buckets = new Map<string, { tokens: number; at: number }>();

	constructor(
		private readonly limit: BucketLimit,
		private readonly now: () => number,
	) {
		if (
			!(limit.capacity >= 1) ||
			!Number.isFinite(limit.capacity) ||
			!(limit.per_second > 0) ||
			!Number.isFinite(limit.per_second)
		)
			throw new Error("RateLimiter: capacity and per_second must be positive");
	}

	private level(key: string): { tokens: number; at: number } {
		const t = this.now();
		const kept = this.buckets.get(key);
		if (kept === undefined) return { tokens: this.limit.capacity, at: t };
		const elapsed = Math.max(0, t - kept.at) / 1000;
		return {
			tokens: Math.min(
				this.limit.capacity,
				kept.tokens + elapsed * this.limit.per_second,
			),
			at: t,
		};
	}

	private wait(tokens: number): number {
		return Math.max(1, Math.ceil((1 - tokens) / this.limit.per_second));
	}

	/** Whether a request would be refused now, without using a token. */
	check(key: string): Take {
		const b = this.level(key);
		return b.tokens >= 1
			? { ok: true }
			: { ok: false, retry_after_s: this.wait(b.tokens) };
	}

	/** Uses one token, or refuses with the seconds until one is back. */
	take(key: string): Take {
		const b = this.level(key);
		if (b.tokens < 1) {
			this.buckets.set(key, b);
			return { ok: false, retry_after_s: this.wait(b.tokens) };
		}
		this.buckets.delete(key);
		this.buckets.set(key, { tokens: b.tokens - 1, at: b.at });
		this.prune();
		return { ok: true };
	}

	/** How many keys are kept (tests). */
	get size(): number {
		return this.buckets.size;
	}

	private prune(): void {
		if (this.buckets.size <= MAX_KEYS) return;
		for (const [key] of this.buckets) {
			if (this.level(key).tokens >= this.limit.capacity)
				this.buckets.delete(key);
			if (this.buckets.size <= MAX_KEYS / 2) return;
		}
		// Map order is insertion order, and take() re-inserts: the first keys are the least recent.
		for (const [key] of this.buckets) {
			this.buckets.delete(key);
			if (this.buckets.size <= MAX_KEYS / 2) return;
		}
	}
}
