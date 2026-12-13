import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { GandalfClient, isApiError, normalizeBaseUrl } from "../api/client";
import { MockGandalf } from "../api/mock";
import type { GandalfApi, Me } from "../api/types";
import { servedVersions } from "../lib/moreMenu";
import { forgetPhotos } from "../lib/photoCache";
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
	/** Forgets the pairing on this phone only (a revoked token, or after `forget`). */
	unpair: () => Promise<void>;
	/**
	 * Settings > Unpair: asks the computer to revoke this phone's token (`POST /unpair`), then forgets
	 * it here whatever the answer. When the computer could not be told, `unpairNote` says so.
	 */
	forget: () => Promise<void>;
	/** Shown on the pairing screen after `forget` when the computer may still accept the token. */
	unpairNote: string | null;
	/** The contract versions the computer serves (`/healthz`), or null when it couldn't be asked. */
	versions: number[] | null;
};

/** The longest phone name the computer keeps (review m5). */
export const DEVICE_NAME_MAX = 60;

export const UNPAIR_NOT_TOLD =
	"This phone forgot the computer, but couldn't tell the computer. On the computer, run pnpm phone:devices, then pnpm phone:unpair with this phone's id, so its key stops working there too.";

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
	const [unpairNote, setUnpairNote] = useState<string | null>(null);
	const [versions, setVersions] = useState<number[] | null>(null);
	const mockApi = useRef<MockGandalf | null>(null);
	if (mock && !mockApi.current) mockApi.current = new MockGandalf();

	const unpair = useCallback(async () => {
		await clearPairing();
		forgetPhotos();
		setPairing(null);
		setMe(null);
		setVersions(null);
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
		if (status !== "paired") return;
		void reloadMe();
		let alive = true;
		api
			.healthz()
			.then((h) => {
				if (alive) setVersions(servedVersions(h));
			})
			.catch(() => {
				if (alive) setVersions(null);
			});
		return () => {
			alive = false;
		};
	}, [status, reloadMe, api]);

	const forget = useCallback(async () => {
		let note: string | null = null;
		try {
			await api.unpairSelf();
		} catch (e) {
			// 401 unpaired: the computer had already revoked it. Anything else: it may still work there.
			if (!(isApiError(e) && e.kind === "unpaired")) note = UNPAIR_NOT_TOLD;
		}
		await unpair();
		setUnpairNote(note);
	}, [api, unpair]);

	const pair = useCallback(
		async (url: string, code: string, deviceName: string) => {
			const baseUrl = normalizeBaseUrl(url);
			const client: GandalfApi =
				injected ?? (mock && mockApi.current ? mockApi.current : new GandalfClient({ baseUrl, token: null }));
			const res = await client.pair(code, deviceName.slice(0, DEVICE_NAME_MAX));
			const p: StoredPairing = { baseUrl, token: res.token, deviceId: res.device_id };
			if (!mock) await savePairing(p);
			setPairing(p);
			setUnpairNote(null);
			setStatus("paired");
		},
		[injected, mock],
	);

	const value = useMemo<Session>(
		() => ({ status, mock, pairing, api, me, meError, reloadMe, pair, unpair, forget, unpairNote, versions }),
		[status, mock, pairing, api, me, meError, reloadMe, pair, unpair, forget, unpairNote, versions],
	);
	return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}
