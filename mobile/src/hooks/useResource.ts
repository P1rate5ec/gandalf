import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { isApiError } from "../api/client";
import type { GandalfApi } from "../api/types";
import { useLive } from "../session/LiveContext";
import { useApi } from "../session/SessionContext";

export type Resource<T> = {
	data: T | null;
	error: unknown;
	loading: boolean;
	refreshing: boolean;
	/** Pull to refresh: keeps the data on screen while fetching. */
	refresh: () => Promise<void>;
	/** Retry after an error: shows the loading state. */
	reload: () => Promise<void>;
	setData: (fn: (prev: T | null) => T | null) => void;
};

/**
 * Loads one thing from the computer, with loading / error / refresh states. Refetches quietly when
 * the screen comes back into view and when the computer reports something new (events poll).
 * A 401 is handled centrally by the client (back to pairing), so it is not shown as an error.
 */
export function useResource<T>(load: (api: GandalfApi) => Promise<T>, key = ""): Resource<T> {
	const api = useApi();
	const { tick } = useLive();
	const [data, setDataState] = useState<T | null>(null);
	const [error, setError] = useState<unknown>(null);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const loadRef = useRef(load);
	loadRef.current = load;
	const alive = useRef(true);
	const hasData = useRef(false);

	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);

	const run = useCallback(
		async (mode: "load" | "refresh" | "quiet") => {
			if (mode === "load") setLoading(true);
			if (mode === "refresh") setRefreshing(true);
			try {
				const v = await loadRef.current(api);
				if (!alive.current) return;
				hasData.current = true;
				setDataState(v);
				setError(null);
			} catch (e) {
				if (!alive.current) return;
				if (isApiError(e) && e.kind === "unpaired") return;
				// A quiet refetch that fails keeps showing what we had.
				if (mode !== "quiet" || !hasData.current) setError(e);
			} finally {
				if (alive.current) {
					setLoading(false);
					setRefreshing(false);
				}
			}
		},
		[api],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: key changes mean a new thing to load
	useEffect(() => {
		hasData.current = false;
		setDataState(null);
		void run("load");
	}, [run, key]);

	const first = useRef(true);
	useFocusEffect(
		useCallback(() => {
			if (first.current) {
				first.current = false;
				return;
			}
			void run("quiet");
		}, [run]),
	);

	const lastTick = useRef(tick);
	useEffect(() => {
		if (tick !== lastTick.current) {
			lastTick.current = tick;
			void run("quiet");
		}
	}, [tick, run]);

	return {
		data,
		error,
		loading: loading && !data,
		refreshing,
		refresh: () => run("refresh"),
		reload: () => run("load"),
		setData: (fn) => setDataState((prev) => fn(prev)),
	};
}
