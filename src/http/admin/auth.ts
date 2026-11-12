import { createHash, timingSafeEqual } from "node:crypto";
import type { Clock } from "../../adapters/clock/port.js";

export const AUTH_REALM = "inspection";
export const ADMIN_USER = "admin";
const MAX_FAILURES = 10;
const WINDOW_MS = 5 * 60_000;
const MAX_TRACKED_ADDRESSES = 10_000;

const digest = (text: string): Buffer =>
	createHash("sha256").update(text, "utf8").digest();

/** Constant-time over equal-length digests. */
function sameSecret(given: string, expected: string): boolean {
	return timingSafeEqual(digest(given), digest(expected));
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

/** HTTP Basic check plus an in-memory failed-attempt limit per remote address. */
export class AdminAuth {
	private readonly failures = new Map<string, number[]>();

	constructor(
		private readonly password: string,
		private readonly clock: Clock,
	) {}

	check(address: string, header: string | undefined): AuthDecision {
		const now = this.clock.now().getTime();
		const recent = (this.failures.get(address) ?? []).filter(
			(at) => now - at < WINDOW_MS,
		);
		if (recent.length >= MAX_FAILURES) {
			this.failures.set(address, recent);
			return "rate_limited";
		}
		const given = parseBasic(header);
		if (given === undefined) {
			// No credentials yet (a browser's first request) is a challenge, not a failure.
			if (header === undefined) return "unauthorized";
			this.recordFailure(address, recent, now);
			return "unauthorized";
		}
		// Both comparisons always run: no early exit on the user name.
		const userOk = sameSecret(given.user, ADMIN_USER);
		const passwordOk = sameSecret(given.password, this.password);
		if (userOk && passwordOk) return "allowed";
		this.recordFailure(address, recent, now);
		return "unauthorized";
	}

	private recordFailure(address: string, recent: number[], now: number): void {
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
