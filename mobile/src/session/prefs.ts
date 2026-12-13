import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

// This phone's own choices (lane pushvoice): whether answers are read aloud. Not secret, but kept in
// the same store as the pairing so nothing is written to plain files. On the web preview, memory.

export type PhonePrefs = { speakAnswers: boolean };

const KEY = "gandalf.prefs.v1";
const DEFAULTS: PhonePrefs = { speakAnswers: false };
let memory: string | null = null;
const onWeb = Platform.OS === "web";

export async function loadPrefs(): Promise<PhonePrefs> {
	try {
		const raw = onWeb ? memory : await SecureStore.getItemAsync(KEY);
		if (!raw) return DEFAULTS;
		const v = JSON.parse(raw) as Partial<PhonePrefs>;
		return { speakAnswers: v.speakAnswers === true };
	} catch {
		return DEFAULTS;
	}
}

export async function savePrefs(p: PhonePrefs): Promise<void> {
	const raw = JSON.stringify(p);
	if (onWeb) {
		memory = raw;
		return;
	}
	await SecureStore.setItemAsync(KEY, raw, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}
