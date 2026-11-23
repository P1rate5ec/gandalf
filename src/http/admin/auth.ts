import { createHash } from "node:crypto";
import type { Clock } from "../../adapters/clock/port.js";
import { type AdminLogin, verifyLogin } from "./login_store.js";

export const AUTH_REALM = "inspection";
const MAX_FAILURES = 10;
const WINDOW_MS = 5 * 60_000;
const MAX_TRACKED_ADDRESSES = 10_000;
/** A successful check is remembered this long, then scrypt runs again. */
export const AUTH_CACHE_TTL_MS = 60_000;
const MAX_AUTH_CACHE = 32;

export type LoginVerifier = (
	record: AdminLogin,
	username: string,
	password: string,
) => Promise<boolean>;

/**
 * A cache key for one successful password. It is a hash of the stored login
 * (so a replaced login file misses) and of the presented name and password.
 * The password itself is not kept. A failure is never cached: every wrong
 * password still pays for scrypt.
 */
function successKey(
	record: AdminLogin,
	username: string,
	password: string,
): string {
	return createHash("sha256")
		.update(record.hash_b64)
		.update("\0")
		.update(record.salt_b64)
		.update("\0")
		.update(username.normalize("NFKC"))
		.update("\0")
		.update(password.normalize("NFKC"))
		.digest("hex");
}

export function parseBasic(
	header: string | undefined,
): { user: string; password: string } | undefined {
	if (header === undefined) return undefined;
	const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(header);
	if (match?.[1] === undefined) return undefined;
	const decoded = Buffer.from(match[1], "base64").toString("utf8");
	const colon = decoded.indexOf(":");
	if (colon < 0) return undefined;
	return { user: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

export type AuthDecision = "allowed" | "unauthorized" | "rate_limited";

/**
 * HTTP Basic check against the stored login (user name and scrypt hash), plus an
 * in-memory failed-attempt limit per remote address. A successful check is
 * remembered for AUTH_CACHE_TTL_MS so a page of requests does not run scrypt
 * each time. The cache holds a hash, not the password, and it is dropped when
 * the stored hash changes or the window ends. A failure is never remembered.
 * Verifications still in flight count against the limit, so a burst of slow
 * checks cannot all start before the first failure is recorded.
 */
export class AdminAuth {
	private readonly failures = new Map<string, number[]>();
	private readonly inFlight = new Map<string, number>();
	private readonly successes = new Map<string, number>();

	constructor(
		private readonly login: AdminLogin,
		private readonly clock: Clock,
		private readonly verify: LoginVerifier = verifyLogin,
	) {}

	async check(
		address: string,
		header: string | undefined,
	): Promise<AuthDecision> {
		const now = this.clock.now().getTime();
		const recent = (this.failures.get(address) ?? []).filter(
			(at) => now - at < WINDOW_MS,
		);
		const pending = this.inFlight.get(address) ?? 0;
		if (recent.length + pending >= MAX_FAILURES) {
			this.failures.set(address, recent);
			return "rate_limited";
		}
		const given = parseBasic(header);
		if (given === undefined) {
			// No credentials yet (a browser's first request) is a challenge, not a failure.
			if (header === undefined) return "unauthorized";
			this.recordFailure(address, now);
			return "unauthorized";
		}
		const key = successKey(this.login, given.user, given.password);
		const cachedUntil = this.successes.get(key);
		if (cachedUntil !== undefined && cachedUntil > now) return "allowed";
		if (cachedUntil !== undefined) this.successes.delete(key);
		this.inFlight.set(address, pending + 1);
		let ok = false;
		try {
			ok = await this.verify(this.login, given.user, given.password);
		} finally {
			const left = (this.inFlight.get(address) ?? 1) - 1;
			if (left <= 0) this.inFlight.delete(address);
			else this.inFlight.set(address, left);
		}
		if (ok) {
			this.remember(key, this.clock.now().getTime());
			return "allowed";
		}
		this.recordFailure(address, this.clock.now().getTime());
		return "unauthorized";
	}

	private remember(key: string, now: number): void {
		if (!this.successes.has(key) && this.successes.size >= MAX_AUTH_CACHE) {
			const oldest = this.successes.keys().next().value;
			if (oldest !== undefined) this.successes.delete(oldest);
		}
		this.successes.set(key, now + AUTH_CACHE_TTL_MS);
	}

	private recordFailure(address: string, now: number): void {
		const recent = (this.failures.get(address) ?? []).filter(
			(at) => now - at < WINDOW_MS,
		);
		if (
			!this.failures.has(address) &&
			this.failures.size >= MAX_TRACKED_ADDRESSES
		) {
			const oldest = this.failures.keys().next().value;
			if (oldest !== undefined) this.failures.delete(oldest);
		}
		this.failures.set(address, [...recent, now]);
	}
}
