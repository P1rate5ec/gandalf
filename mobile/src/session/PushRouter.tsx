import { useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { configureForeground, pushHref, turnOnPush } from "../lib/push";
import { useSession } from "./SessionContext";

/**
 * Lane pushvoice (D-158). While paired: shows alerts that come in with the app open, opens the
 * screen a tapped alert names (also when the tap started the app), and sends a new push token to the
 * computer when the system changes it, if alerts are on there.
 */
export function PushRouter() {
	const { status, api, mock } = useSession();
	const router = useRouter();
	const handled = useRef<string | null>(null);

	useEffect(() => {
		if (Platform.OS === "web" || status !== "paired") return;
		configureForeground();
		const open = (r: Notifications.NotificationResponse | null) => {
			if (!r) return;
			const id = r.notification.request.identifier;
			if (handled.current === id) return;
			handled.current = id;
			router.push(pushHref(r.notification.request.content.data) as never);
			Notifications.clearLastNotificationResponse();
		};
		void Notifications.getLastNotificationResponseAsync()
			.then(open)
			.catch(() => undefined);
		const tapped = Notifications.addNotificationResponseReceivedListener(open);
		const renewed = Notifications.addPushTokenListener(() => {
			if (mock) return;
			// The system gave a new token: ask for the Expo one again and tell the computer, if alerts are on.
			void (async () => {
				const now = await api.pushStatus();
				if (!now.registered) return;
				await turnOnPush(api, now.urgent_only);
			})().catch(() => undefined);
		});
		return () => {
			tapped.remove();
			renewed.remove();
		};
	}, [status, api, mock, router]);

	return null;
}
