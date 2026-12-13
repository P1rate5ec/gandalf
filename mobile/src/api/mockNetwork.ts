import { ApiError } from "./client";
import type { GandalfApi } from "./types";

// The practice computer's network (lane field, D-168): a switch that makes every call fail as if
// the phone had no signal, so the offline states can be shown and tested without a real phone.
// In mock mode the web preview turns it with `globalThis.__gandalfMockOffline = true` (screenshots).

export type NetworkSwitch = { offline: boolean };

declare global {
	// eslint-disable-next-line no-var
	var __gandalfMockOffline: boolean | undefined;
}

/** `api`, behind a switch: while `net.offline` (or the global flag) is on, every call is "offline". */
export function behindSwitch<T extends GandalfApi>(api: T, net: NetworkSwitch = { offline: false }): T {
	return new Proxy(api, {
		get(target, prop, receiver) {
			const value = Reflect.get(target, prop, receiver);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				if (net.offline || globalThis.__gandalfMockOffline === true) {
					// A sync method (voiceReplySource) has nothing to fetch: it answers as before.
					if (prop === "voiceReplySource") return null;
					return Promise.reject(new ApiError("offline", "offline", "Can't reach your computer right now.", null));
				}
				return value.apply(target, args);
			};
		},
	});
}
