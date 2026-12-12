import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

// The device token lives only in the platform's secure storage (Keychain / Keystore). It is never
// written to plain storage, logs or crash reports. On the web preview (developer use only) there is
// no secure storage, so the pairing is kept in memory and forgotten on reload.

export type StoredPairing = { baseUrl: string; token: string; deviceId: string };

const KEY = "gandalf.pairing.v1";
let memory: string | null = null;
const onWeb = Platform.OS === "web";

export async function loadPairing(): Promise<StoredPairing | null> {
	const raw = onWeb ? memory : await SecureStore.getItemAsync(KEY);
	if (!raw) return null;
	try {
		const v = JSON.parse(raw) as Partial<StoredPairing>;
		if (typeof v.baseUrl === "string" && typeof v.token === "string" && typeof v.deviceId === "string") {
			return { baseUrl: v.baseUrl, token: v.token, deviceId: v.deviceId };
		}
	} catch {
		// fall through: an unreadable entry is treated as no pairing (fail closed)
	}
	await clearPairing();
	return null;
}

export async function savePairing(p: StoredPairing): Promise<void> {
	const raw = JSON.stringify(p);
	if (onWeb) {
		memory = raw;
		return;
	}
	await SecureStore.setItemAsync(KEY, raw, {
		keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
	});
}

export async function clearPairing(): Promise<void> {
	if (onWeb) {
		memory = null;
		return;
	}
	await SecureStore.deleteItemAsync(KEY);
}
