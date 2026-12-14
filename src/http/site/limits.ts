import type { Clock } from "../../adapters/clock/port.js";
import type { BusinessConfig } from "../../config/business.js";
import { FailureLimiter } from "../shared/failure_limiter.js";

/*
 * Spam limits without a third party: counts per visitor address in this process's memory, and one
 * count over everybody. An IPv6 visitor is counted by /64, the smallest block a home gets.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** As shipped; `website.limits` of the business configuration replaces the first three. */
export const SITE_LIMITS = {
	/** Estimate and booking forms sent. */
	submission: { max: 6, window_ms: HOUR, total: 120 },
	/** Pages that file nothing but cost a read or a check (a read-back, a refused form). */
	attempt: { max: 40, window_ms: HOUR, total: 2000 },
	/** Visit numbers tried. The service's own limits (3 and 30 a day) come on top. */
	visit_number: { max: 6, window_ms: 24 * HOUR, total: 60 },
	chat_message: { max: 40, window_ms: 10 * MINUTE, total: 600 },
	chat_open: { max: 12, window_ms: HOUR, total: 300 },
	/** D-165: the page asks every 5 s whether someone from the team wrote; 10 minutes of it. */
	chat_update: { max: 150, window_ms: 10 * MINUTE, total: 6000 },
} as const;
export type SiteLimit = keyof typeof SITE_LIMITS;
export type SiteLimits = Readonly<
	Record<SiteLimit, { max: number; window_ms: number; total: number }>
>;

export function siteLimits(
	own: BusinessConfig["website"]["limits"],
): SiteLimits {
	return {
		...SITE_LIMITS,
		submission: {
			...SITE_LIMITS.submission,
			max: own.forms_per_hour,
			total: own.forms_per_hour_everybody,
		},
		attempt: {
			...SITE_LIMITS.attempt,
			max: own.form_pages_per_hour,
			total: own.form_pages_per_hour_everybody,
		},
		visit_number: {
			...SITE_LIMITS.visit_number,
			max: own.visit_lookups_per_day,
			total: own.visit_lookups_per_day_everybody,
		},
	};
}

const EVERYBODY = "*";

export function addressKey(ip: string): string {
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
	if (mapped?.[1] !== undefined) return mapped[1];
	if (!ip.includes(":")) return ip;
	const [head = "", tail] = ip.toLowerCase().split("%")[0]?.split("::") ?? [];
	const left = head === "" ? [] : head.split(":");
	const right = tail === undefined || tail === "" ? [] : tail.split(":");
	const zeros = Math.max(0, 8 - left.length - right.length);
	const groups =
		tail === undefined
			? left
			: [...left, ...Array<string>(zeros).fill("0"), ...right];
	return groups
		.slice(0, 4)
		.map((g) => g.replace(/^0+(?=.)/, ""))
		.join(":");
}

export class SiteLimiter {
	private readonly each = new Map<SiteLimit, FailureLimiter>();
	private readonly all = new Map<SiteLimit, FailureLimiter>();

	/** What was counted already: the same form sent again is not a new try. Oldest out first. */
	private readonly done = new Set<string>();

	constructor(clock: Clock, limits: SiteLimits = SITE_LIMITS) {
		for (const name of Object.keys(SITE_LIMITS) as SiteLimit[]) {
			const { max, window_ms, total } = limits[name];
			const options = { window_ms, max_tracked_addresses: 10_000 };
			this.each.set(
				name,
				new FailureLimiter(clock, { ...options, max_failures: max }),
			);
			this.all.set(
				name,
				new FailureLimiter(clock, { ...options, max_failures: total }),
			);
		}
	}

	isOver(name: SiteLimit, ip: string): boolean {
		return (
			this.each.get(name)?.isLimited(addressKey(ip)) === true ||
			this.all.get(name)?.isLimited(EVERYBODY) === true
		);
	}

	count(name: SiteLimit, ip: string): void {
		this.each.get(name)?.recordFailure(addressKey(ip));
		this.all.get(name)?.recordFailure(EVERYBODY);
	}

	/** What was counted before it was looked at turned out to be none. */
	uncount(name: SiteLimit, ip: string): void {
		this.each.get(name)?.forgetLast(addressKey(ip));
		this.all.get(name)?.forgetLast(EVERYBODY);
	}

	isRepeat(key: string): boolean {
		return this.done.has(key);
	}

	remember(key: string): void {
		const oldest = this.done.values().next().value;
		if (this.done.size >= 10_000 && oldest !== undefined)
			this.done.delete(oldest);
		this.done.add(key);
	}

	/** Counts one form, named by a key only its own visitor can make, once however often it comes. */
	countOnce(name: SiteLimit, ip: string, key: string): void {
		if (this.isRepeat(key)) return;
		this.remember(key);
		this.count(name, ip);
	}
}
