import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

/*
 * Light touch feedback on key actions (D-170): send, a suggestion, opening the drawer, the mic
 * starting and stopping. Never on the web preview, and never in a way that can throw into a screen.
 */

type Kind = "tap" | "select" | "success" | "warning";

export function haptic(kind: Kind = "tap"): void {
	if (Platform.OS === "web") return;
	try {
		const h = Haptics as unknown as {
			impactAsync?: (s: unknown) => Promise<void>;
			selectionAsync?: () => Promise<void>;
			notificationAsync?: (t: unknown) => Promise<void>;
			ImpactFeedbackStyle?: { Light?: unknown; Medium?: unknown };
			NotificationFeedbackType?: { Success?: unknown; Warning?: unknown };
		};
		let p: Promise<void> | undefined;
		if (kind === "select") p = h.selectionAsync?.();
		else if (kind === "success") p = h.notificationAsync?.(h.NotificationFeedbackType?.Success);
		else if (kind === "warning") p = h.notificationAsync?.(h.NotificationFeedbackType?.Warning);
		else p = h.impactAsync?.(h.ImpactFeedbackStyle?.Light);
		void p?.catch(() => undefined);
	} catch {
		// Feedback is a nicety: a phone without it carries on.
	}
}
