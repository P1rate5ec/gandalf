import { isApiError } from "../api/client";
import type { GandalfApi } from "../api/types";
import type { ReadCache } from "./cache";
import type { Connectivity } from "./net";

// The app's calls, with the read cache behind them (lane field, D-168). A read the field needs is
// kept when the computer answers it; when the computer can't be reached the kept answer is given
// instead, marked with when it was kept (`cachedAt`). Everything else goes through unchanged: a
// change is never "done" from the cache, and a money or approval call fails as before.

/** When a shown answer came from the cache: the time it was kept. Undefined for a live answer. */
const kept = new WeakMap<object, string>();

/**
 * The time a shown answer was kept, when it came from the cache. A screen often shows a part of the
 * answer (`jobs.jobs`) or a copy with more beside it (`{ ...thread, waiting }`), so the answer and
 * each of its direct parts carry the mark, and a value is looked at, then its direct parts.
 */
export function cachedAt(data: unknown): string | undefined {
	if (data === null || typeof data !== "object") return undefined;
	const own = kept.get(data);
	if (own !== undefined) return own;
	for (const part of Object.values(data)) {
		if (part !== null && typeof part === "object") {
			const at = kept.get(part);
			if (at !== undefined) return at;
		}
	}
	return undefined;
}

function mark(data: object, at: string) {
	kept.set(data, at);
	for (const part of Object.values(data)) if (part !== null && typeof part === "object") kept.set(part, at);
}

/**
 * A screen's own copy of a kept answer after a change it made on the phone (a task closed, an alert
 * acknowledged): it is still what the phone kept, so it keeps the "Offline, last updated" time.
 */
export function stillKept<T>(from: unknown, next: T): T {
	const at = cachedAt(from);
	if (at !== undefined && next !== null && typeof next === "object") mark(next, at);
	return next;
}

/** The cache name for a read call, or undefined when that call is not kept. */
export function readName(method: string, args: readonly unknown[]): string | undefined {
	const id = typeof args[0] === "string" ? args[0] : undefined;
	switch (method) {
		case "me":
		case "today":
		case "inbox":
		case "jobs":
		case "tasks":
		case "alerts":
			return method;
		case "contacts":
			// Only the whole list; a search is not kept.
			return id === undefined || id.trim() === "" ? "contacts" : undefined;
		case "thread":
			return id === undefined ? undefined : `thread:${id}`;
		case "job":
			return id === undefined ? undefined : `job:${id}`;
		case "jobNotes":
			return id === undefined ? undefined : `job_notes:${id}`;
		// Lane jobsched: a job's checklist and time, shown offline as last kept.
		case "jobChecklist":
			return id === undefined ? undefined : `job_checklist:${id}`;
		case "jobTime":
			return id === undefined ? undefined : `job_time:${id}`;
		case "contact":
			return id === undefined ? undefined : `contact:${id}`;
		default:
			return undefined;
	}
}

/** A failure that says the computer could not be reached (or did not answer in time). */
export const unreachable = (e: unknown): boolean => isApiError(e) && e.kind === "offline";

export function withOffline(api: GandalfApi, cache: ReadCache, net: Connectivity): GandalfApi {
	return new Proxy(api, {
		get(target, prop, receiver) {
			const value = Reflect.get(target, prop, receiver);
			if (typeof value !== "function" || typeof prop !== "string") return value;
			return (...args: unknown[]) => {
				const out = value.apply(target, args);
				if (!(out instanceof Promise)) return out;
				const name = readName(prop, args);
				const photoName = prop === "photo" ? args.map(String).join(":") : undefined;
				return out.then(
					async (answer: unknown) => {
						net.reached();
						// Kept before the answer is shown (a few milliseconds); a failure to keep never fails the read.
						if (name !== undefined) await cache.save(name, answer).catch(() => undefined);
						if (photoName !== undefined) await cache.savePhoto(photoName, answer as never).catch(() => undefined);
						return answer;
					},
					async (e: unknown) => {
						if (!unreachable(e)) {
							// The computer answered (a refusal is an answer).
							if (isApiError(e) && e.kind === "server") net.reached();
							throw e;
						}
						net.lost();
						if (name !== undefined) {
							const got = await cache.load<object>(name).catch(() => null);
							if (got && got.data !== null && typeof got.data === "object") {
								mark(got.data, got.saved_at);
								return got.data;
							}
						}
						if (photoName !== undefined) {
							const photo = await cache.loadPhoto(photoName).catch(() => null);
							if (photo) return photo;
						}
						throw e;
					},
				);
			};
		},
	});
}
