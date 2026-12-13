import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { GandalfClient, normalizeBaseUrl } from "../api/client";
import { MockGandalf } from "../api/mock";
import type { GandalfApi, Me } from "../api/types";
import { clearPairing, loadPairing, type StoredPairing, savePairing } from "./storage";

export const MOCK_MODE = process.env.EXPO_PUBLIC_GANDALF_MOCK === "1";

export type SessionStatus = "loading" | "unpaired" | "paired";

export type Session = {
	status: SessionStatus;
	mock: boolean;
	pairing: StoredPairing | null;
	api: GandalfApi;
	me: Me | null;
	meError: unknown;
	reloadMe: () => Promise<void>;
	pair: (url: string, code: string, deviceName: string) => Promise<void>;
	unpair: () => Promise<void>;
};

const SessionCtx = createContext<Session | null>(null);

export function useSession(): Session {
	const s = useContext(SessionCtx);
	if (!s) throw new Error("useSession outside SessionProvider");
	return s;
}

export function useApi(): GandalfApi {
	return useSession().api;
}

const MOCK_PAIRING: StoredPairing = { baseUrl: "https://practice.local/m/v1", token: "mock", deviceId: "dev_mock_01" };

type Props = {
	children: ReactNode;
	/** Tests pass their own API; otherwise mock mode or the real client is chosen. */
	api?: GandalfApi;
	initialPairing?: StoredPairing | null;
	mock?: boolean;
};

export function SessionProvider({ children, api: injected, initialPairing, mock = MOCK_MODE }: Props) {
	const [status, setStatus] = useState<SessionStatus>(initialPairing === undefined ? "loading" : initialPairing ? "paired" : "unpaired");
	const [pairing, setPairing] = useState<StoredPairing | null>(initialPairing ?? null);
	const [me, setMe] = useState<Me | null>(null);
	const [meError, setMeError] = useState<unknown>(null);
	const mockApi = useRef<MockGandalf | null>(null);
	if (mock && !mockApi.current) mockApi.current = new MockGandalf();

	const unpair = useCallback(async () => {
		await clearPairing();
		setPairing(null);
		setMe(null);
		setStatus("unpaired");
	}, []);

	useEffect(() => {
		if (initialPairing !== undefined) return;
		let alive = true;
		(async () => {
			const p = mock ? MOCK_PAIRING : await loadPairing().catch(() => null);
			if (!alive) return;
			setPairing(p);
			setStatus(p ? "paired" : "unpaired");
		})();
		return () => {
			alive = false;
		};
	}, [initialPairing, mock]);

	const api: GandalfApi = useMemo(() => {
		if (injected) return injected;
		if (mock && mockApi.current) return mockApi.current;
		return new GandalfClient({
			baseUrl: pairing?.baseUrl ?? "https://unpaired.invalid",
			token: pairing?.token ?? null,
			onUnpaired: () => {
				void unpair();
			},
		});
	}, [injected, mock, pairing, unpair]);

	const reloadMe = useCallback(async () => {
		try {
			setMeError(null);
			setMe(await api.me());
		} catch (e) {
			setMeError(e);
		}
	}, [api]);

	useEffect(() => {
		if (status === "paired") void reloadMe();
	}, [status, reloadMe]);

	const pair = useCallback(
		async (url: string, code: string, deviceName: string) => {
			const baseUrl = normalizeBaseUrl(url);
			const client: GandalfApi =
				injected ?? (mock && mockApi.current ? mockApi.current : new GandalfClient({ baseUrl, token: null }));
			const res = await client.pair(code, deviceName);
			const p: StoredPairing = { baseUrl, token: res.token, deviceId: res.device_id };
			if (!mock) await savePairing(p);
			setPairing(p);
			setStatus("paired");
		},
		[injected, mock],
	);

	const value = useMemo<Session>(
		() => ({ status, mock, pairing, api, me, meError, reloadMe, pair, unpair }),
		[status, mock, pairing, api, me, meError, reloadMe, pair, unpair],
	);
	return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}
