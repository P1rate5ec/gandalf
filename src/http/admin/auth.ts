import type { Clock } from "../../adapters/clock/port.js";
import { type AdminLogin, verifyLogin } from "./login_store.js";

export const AUTH_REALM = "inspection";
const MAX_FAILURES = 10;
const WINDOW_MS = 5 * 60_000;
const MAX_TRACKED_ADDRESSES = 10_000;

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
 * in-memory failed-attempt limit per remote address. Nothing about a successful
 * check is cached. Verifications still in flight count against the limit, so a
 * burst of slow checks cannot all start before the first failure is recorded.
 */
export class AdminAuth {
	private readonly failures = new Map<string, number[]>();
	private readonly inFlight = new Map<string, number>();

	constructor(
		private readonly login: AdminLogin,
		private readonly clock: Clock,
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
		this.inFlight.set(address, pending + 1);
		let ok = false;
		try {
			ok = await verifyLogin(this.login, given.user, given.password);
		} finally {
			const left = (this.inFlight.get(address) ?? 1) - 1;
			if (left <= 0) this.inFlight.delete(address);
			else this.inFlight.set(address, left);
		}
		if (ok) return "allowed";
		this.recordFailure(address, this.clock.now().getTime());
		return "unauthorized";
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
