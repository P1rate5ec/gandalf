import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import type { GandalfEvent } from "../api/types";
import { useSession } from "./SessionContext";

// Keeps the app current while it is open: polls GET /events every 5 s (contract v1) when the app is
// in the foreground, bumps `tick` when something new arrives so screens refetch, and keeps the
// approvals count for the tab badge.

type Live = {
	tick: number;
	approvalsCount: number | null;
	latest: GandalfEvent | null;
	refreshApprovals: () => Promise<void>;
};

const NOOP: Live = { tick: 0, approvalsCount: null, latest: null, refreshApprovals: async () => {} };
const LiveCtx = createContext<Live>(NOOP);

export function useLive(): Live {
	return useContext(LiveCtx);
}

export const EVENTS_POLL_MS = 5_000;

export function LiveProvider({ children, pollMs = EVENTS_POLL_MS }: { children: ReactNode; pollMs?: number }) {
	const { api, status } = useSession();
	const [tick, setTick] = useState(0);
	const [approvalsCount, setApprovalsCount] = useState<number | null>(null);
	const [latest, setLatest] = useState<GandalfEvent | null>(null);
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
					setLatest(r.events[r.events.length - 1] ?? null);
					setTick((x) => x + 1);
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

	const value = useMemo(() => ({ tick, approvalsCount, latest, refreshApprovals }), [tick, approvalsCount, latest, refreshApprovals]);
	return <LiveCtx.Provider value={value}>{children}</LiveCtx.Provider>;
}
