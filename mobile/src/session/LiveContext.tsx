import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { GandalfEvent } from "../api/types";
import { useSession } from "./SessionContext";

// Keeps the app current while it is open: polls GET /events every 5 s (contract v1) when the app is
// in the foreground, bumps `tick` when something new arrives so screens refetch, and keeps the
// approvals count for the drawer badge.
//
// D-172: the tick is not part of the context's value. A poll that finds something new used to give
// every `useLive()` reader a new value, so every mounted screen and the drawer rendered again before
// anything was fetched. Now a reader subscribes: `useLiveTick()` for the number, `useOnLiveTick(fn)`
// to act on it without rendering (what `useResource` does).

type Live = {
	approvalsCount: number | null;
	refreshApprovals: () => Promise<void>;
};

/** The event beat: the newest tick and event, and who to tell. */
export type LiveBeat = {
	subscribe: (fn: () => void) => () => void;
	tick: () => number;
	latest: () => GandalfEvent | null;
};

function makeBeat(): LiveBeat & { bump: (e: GandalfEvent | null) => void } {
	let tick = 0;
	let latest: GandalfEvent | null = null;
	const listeners = new Set<() => void>();
	return {
		subscribe: (fn) => {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		tick: () => tick,
		latest: () => latest,
		bump: (e) => {
			tick += 1;
			latest = e;
			for (const fn of [...listeners]) fn();
		},
	};
}

const NOOP: Live = { approvalsCount: null, refreshApprovals: async () => {} };
const LiveCtx = createContext<Live>(NOOP);
const BeatCtx = createContext<LiveBeat>(makeBeat());

export function useLive(): Live {
	return useContext(LiveCtx);
}

/** The number of polls that found something new; renders the reader again on each one. */
export function useLiveTick(): number {
	const beat = useContext(BeatCtx);
	return useSyncExternalStore(beat.subscribe, beat.tick, beat.tick);
}

/** Calls `fn` each time a poll finds something new, without rendering the reader. */
export function useOnLiveTick(fn: () => void): void {
	const beat = useContext(BeatCtx);
	const ref = useRef(fn);
	ref.current = fn;
	useEffect(() => beat.subscribe(() => ref.current()), [beat]);
}

export const EVENTS_POLL_MS = 5_000;

export function LiveProvider({ children, pollMs = EVENTS_POLL_MS }: { children: ReactNode; pollMs?: number }) {
	const { api, status } = useSession();
	const beat = useRef<ReturnType<typeof makeBeat> | null>(null);
	beat.current ??= makeBeat();
	const [approvalsCount, setApprovalsCount] = useState<number | null>(null);
	const lastId = useRef<number | null>(null);
	const [active, setActive] = useState(AppState.currentState === "active" || AppState.currentState == null);

	useEffect(() => {
		const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
		return () => sub.remove();
	}, []);

	const refreshApprovals = useCallback(async () => {
		try {
			const r = await api.approvals();
			setApprovalsCount(r.approvals.length);
		} catch {
			// The badge is a convenience; the Approve tab shows the real state and errors.
		}
	}, [api]);

	useEffect(() => {
		if (status !== "paired") {
			lastId.current = null;
			setApprovalsCount(null);
			return;
		}
		void refreshApprovals();
	}, [status, refreshApprovals]);

	useEffect(() => {
		if (status !== "paired" || !active) return;
		let stopped = false;
		const poll = async () => {
			try {
				// As built: the first poll, without `after`, only says where to start (no backlog).
				const r = await api.events(lastId.current ?? undefined);
				if (stopped) return;
				const first = lastId.current === null;
				lastId.current = r.last_id;
				if (!first && r.events.length > 0) {
					beat.current?.bump(r.events[r.events.length - 1] ?? null);
					void refreshApprovals();
				}
			} catch {
				// Offline: try again on the next beat. Screens show their own offline state.
			}
		};
		void poll();
		const id = setInterval(poll, pollMs);
		return () => {
			stopped = true;
			clearInterval(id);
		};
	}, [api, status, active, pollMs, refreshApprovals]);

	const value = useMemo(() => ({ approvalsCount, refreshApprovals }), [approvalsCount, refreshApprovals]);
	return (
		<BeatCtx.Provider value={beat.current}>
			<LiveCtx.Provider value={value}>{children}</LiveCtx.Provider>
		</BeatCtx.Provider>
	);
}
