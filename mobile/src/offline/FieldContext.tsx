import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useSession } from "../session/SessionContext";
import type { NetState } from "./net";
import { unreachable } from "./offlineApi";
import { type QueuedAction, queueable, type ReplayOutcome, type SafeAction, sendAction } from "./queue";

// The field (lane field, D-168): a safe action is sent at once when the computer answers; when it
// can't be reached the action waits in the queue (sealed on the phone) and is sent, in order, as
// soon as the computer answers again. Anything else fails as before: it needs the computer.

export type RunOutcome = { readonly sent: true; readonly result: unknown } | { readonly sent: false; readonly queued: true };

export type Field = {
	/** What waits, in order. */
	items: readonly QueuedAction[];
	net: NetState;
	/** Sends now, or keeps it for later when the computer can't be reached (safe kinds only). */
	run(action: SafeAction): Promise<RunOutcome>;
	replay(): Promise<ReplayOutcome | null>;
	remove(key: string): Promise<void>;
	retry(key: string): Promise<void>;
};

/** Words the owner sees when a change was kept for later. */
export const QUEUED_WORDS = "No connection to your computer. Saved on this phone; it will be sent when the computer answers.";

/** How often waiting changes are tried while the app is open. */
export const REPLAY_EVERY_MS = 20_000;

const FieldCtx = createContext<Field | null>(null);

export function useField(): Field {
	const f = useContext(FieldCtx);
	if (!f) throw new Error("useField outside FieldProvider");
	return f;
}

export function FieldProvider({ children, everyMs = REPLAY_EVERY_MS }: { children: ReactNode; everyMs?: number }) {
	const { api, status, offline } = useSession();
	const { queue, net } = offline;
	const items = useSyncExternalStore(queue.subscribe, () => queue.items);
	const state = useSyncExternalStore(net.subscribe, () => net.current);
	const apiRef = useRef(api);
	apiRef.current = api;

	useEffect(() => {
		if (status === "paired") void queue.load().catch(() => undefined);
	}, [status, queue]);

	const replay = useCallback(async (): Promise<ReplayOutcome | null> => {
		if (status !== "paired") return null;
		await queue.load();
		if (queue.items.length === 0) return null;
		return queue.replay(apiRef.current).catch(() => null);
	}, [status, queue]);

	// The computer answers again: send what waits.
	useEffect(() => {
		if (state.reachable === true && items.some((i) => i.state === "waiting")) void replay();
	}, [state.reachable, items, replay]);

	// While something waits and the app is open, try now and then (the call fails fast when offline).
	const waiting = items.some((i) => i.state === "waiting");
	useEffect(() => {
		if (!waiting || status !== "paired") return;
		const id = setInterval(() => {
			if (AppState.currentState === "active" || AppState.currentState == null) void replay();
		}, everyMs);
		return () => clearInterval(id);
	}, [waiting, status, everyMs, replay]);

	const run = useCallback(
		async (action: SafeAction): Promise<RunOutcome> => {
			const key = offline.newKey();
			try {
				return { sent: true, result: await sendAction(apiRef.current, action, key) };
			} catch (e) {
				// Could not reach the computer (or no answer in time: it may have been done; the key
				// makes the later send a replay, never a second one).
				if (unreachable(e) && queueable(action)) {
					await queue.add(action, key);
					return { sent: false, queued: true };
				}
				throw e;
			}
		},
		[offline, queue],
	);

	const value = useMemo<Field>(
		() => ({ items, net: state, run, replay, remove: (k) => queue.remove(k), retry: (k) => queue.retry(k).then(() => void replay()) }),
		[items, state, run, replay, queue],
	);
	return <FieldCtx.Provider value={value}>{children}</FieldCtx.Provider>;
}
