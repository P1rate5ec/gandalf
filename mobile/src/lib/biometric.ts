import * as LocalAuthentication from "expo-local-authentication";

export type BiometricResult = { ok: true } | { ok: false; reason: "unavailable" | "cancelled" | "failed"; message: string };

/**
 * Face ID / fingerprint / device passcode before a consequential approval. Fails closed: no
 * hardware or nothing enrolled means no approval from this phone.
 */
export async function confirmWithBiometrics(prompt: string): Promise<BiometricResult> {
	try {
		const [hardware, enrolled] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()]);
		if (!hardware || !enrolled) {
			return {
				ok: false,
				reason: "unavailable",
				message: "Set up Face ID, a fingerprint or a passcode on this phone to approve this.",
			};
		}
		const r = await LocalAuthentication.authenticateAsync({ promptMessage: prompt, cancelLabel: "Cancel", disableDeviceFallback: false });
		if (r.success) return { ok: true };
		const cancelled = r.error === "user_cancel" || r.error === "system_cancel" || r.error === "app_cancel";
		return { ok: false, reason: cancelled ? "cancelled" : "failed", message: cancelled ? "Not approved." : "Couldn't confirm it's you. Not approved." };
	} catch {
		return { ok: false, reason: "unavailable", message: "This phone can't check Face ID right now. Not approved." };
	}
}
