import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import type { GandalfApi } from "../api/types";
import type { PushStatus } from "../api/pushvoice";
import { hrefFor } from "./links";

/*
 * Push alerts on the phone (contract "pushvoice", D-158). The owner turns them on in Settings; only
 * then is the system asked for permission and the phone's Expo push token sent to the computer.
 * What a notification says is fixed on the computer ("2 things need you"); a tap opens the screen
 * named by its link, checked here before the app goes anywhere.
 */

/** Android channels: an emergency call breaks through, everything else is ordinary. */
export const CHANNELS = {
	urgent: { name: "Urgent calls", importance: Notifications.AndroidImportance.MAX },
	default: { name: "Things that need you", importance: Notifications.AndroidImportance.DEFAULT },
} as const;

/** How a notification shows while the app is open: banner and list, a sound only when urgent. */
export function configureForeground(): void {
	Notifications.setNotificationHandler({
		handleNotification: async (n) => {
			const content = n.request.content as { interruptionLevel?: string; data?: { urgent?: unknown } | null };
			const urgent = content.interruptionLevel === "timeSensitive" || content.data?.urgent === true;
			return { shouldShowBanner: true, shouldShowList: true, shouldPlaySound: urgent, shouldSetBadge: true };
		},
	});
}

export type PushSetup =
	| { ok: true; status: PushStatus }
	| { ok: false; why: "web" | "denied" | "no_project" | "no_token" | "server"; message: string };

export const PUSH_WORDS = {
	web: "Alerts work in the phone app, not in a browser.",
	denied: "Notifications are off for Gandalf. Turn them on in the phone's Settings, then try again.",
	no_project:
		"This build of the app has no Expo project yet, so the phone can't get its alert address. The steps are in the app's guide (mobile/README.md, \"Turning on real push\").",
	no_token: "The phone couldn't get its alert address from Apple or Google. Check the internet connection and try again.",
	server: "The computer didn't take the phone's alert address. Try again.",
} as const;

/** The project id the Expo push token is issued for (set by `eas init`, Bobby's step). */
export function projectId(): string | null {
	const eas = (Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined)?.eas;
	const id = Constants.easConfig?.projectId ?? eas?.projectId;
	return typeof id === "string" && id.length > 0 ? id : null;
}

export async function permissionGranted(): Promise<boolean> {
	const p = await Notifications.getPermissionsAsync();
	return p.granted || p.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
}

/**
 * Turns alerts on: the Android channels first (Android 13 shows the prompt only once one exists),
 * then the system's permission, then the token, then the computer.
 */
export async function turnOnPush(api: GandalfApi, urgentOnly: boolean): Promise<PushSetup> {
	if (Platform.OS === "web") return { ok: false, why: "web", message: PUSH_WORDS.web };
	if (Platform.OS === "android")
		for (const [id, c] of Object.entries(CHANNELS)) await Notifications.setNotificationChannelAsync(id, { name: c.name, importance: c.importance });
	let granted = await permissionGranted();
	if (!granted) {
		const asked = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } });
		granted = asked.granted;
	}
	if (!granted) return { ok: false, why: "denied", message: PUSH_WORDS.denied };
	const project = projectId();
	if (!project) return { ok: false, why: "no_project", message: PUSH_WORDS.no_project };
	let token: string;
	try {
		token = (await Notifications.getExpoPushTokenAsync({ projectId: project })).data;
	} catch {
		return { ok: false, why: "no_token", message: PUSH_WORDS.no_token };
	}
	try {
		const status = await api.registerPush(token, Platform.OS === "ios" ? "ios" : "android", urgentOnly);
		return { ok: true, status };
	} catch {
		return { ok: false, why: "server", message: PUSH_WORDS.server };
	}
}

const TABS = new Set(["approve", "inbox", "jobs", "money", "ask", "tasks", "alerts", "unanswered", "answer", "quotes", "reviews"]);
const ID = /^[A-Za-z0-9:_-]{1,80}$/;

/**
 * Where a tapped notification goes. Only a link of the contract's shape is followed; anything else
 * (another app's data, a broken payload) opens Today. `answer` opens Ask with that task's answer.
 */
export function pushHref(data: unknown): string {
	const link = (data as { link?: unknown } | null | undefined)?.link as { tab?: unknown; id?: unknown } | undefined;
	if (!link || typeof link.tab !== "string" || !TABS.has(link.tab)) return "/";
	const id = typeof link.id === "string" && ID.test(link.id) ? link.id : undefined;
	if (link.tab === "answer") return id ? `/ask?task=${encodeURIComponent(id)}` : "/ask";
	return hrefFor(id ? { tab: link.tab, id } : { tab: link.tab });
}
