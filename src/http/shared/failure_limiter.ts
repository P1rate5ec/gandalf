import type { Clock } from "../../adapters/clock/port.js";

export interface FailureLimiterOptions {
	max_failures: number;
	window_ms: number;
	max_tracked_addresses: number;
}

export const DEFAULT_FAILURE_LIMIT: FailureLimiterOptions = {
	max_failures: 10,
	window_ms: 5 * 60_000,
	max_tracked_addresses: 10_000,
};

/** In-memory failed-attempt limit per remote address (single process). */
export class FailureLimiter {
	private readonly failures = new Map<string, number[]>();

	constructor(
		private readonly clock: Clock,
		private readonly options: FailureLimiterOptions = DEFAULT_FAILURE_LIMIT,
	) {}

	isLimited(address: string): boolean {
		const recent = this.recent(address);
		return recent.length >= this.options.max_failures;
	}

	recordFailure(address: string): void {
		const recent = this.recent(address);
		if (
			!this.failures.has(address) &&
			this.failures.size >= this.options.max_tracked_addresses
		) {
			const oldest = this.failures.keys().next().value;
			if (oldest !== undefined) this.failures.delete(oldest);
		}
		this.failures.set(address, [...recent, this.clock.now().getTime()]);
	}

	/** Takes back the last one recorded: what was counted beforehand was no failure. */
	forgetLast(address: string): void {
		const recent = this.recent(address).slice(0, -1);
		if (recent.length === 0) this.failures.delete(address);
		else this.failures.set(address, recent);
	}

	private recent(address: string): number[] {
		const now = this.clock.now().getTime();
		const recent = (this.failures.get(address) ?? []).filter(
			(at) => now - at < this.options.window_ms,
		);
		if (recent.length === 0) this.failures.delete(address);
		else this.failures.set(address, recent);
		return recent;
	}
}
