/**
 * The phone API's push alerts and voice (D-158), read from the environment Bobby sets. Both are off
 * unless he turns them on; every problem is named, never a value.
 *   PHONE_PUSH          off (default) or expo: push alerts through the Expo push service
 *   EXPO_ACCESS_TOKEN   optional with expo: the access token Bobby makes on expo.dev when he turns on
 *                       enhanced push security for his project (recommended). Never logged.
 *   PHONE_PUSH_EVERY_MS default 20000: how often the computer looks for something new (5000 to 300000)
 *   PHONE_VOICE         off (default), voicebox (this computer's voice box, VOICEBOX_PORT; WAV only, so
 *                       an iPhone's recordings), or elevenlabs (ELEVENLABS_API_KEY and
 *                       ELEVENLABS_VOICE_ID; the owner's recordings go to ElevenLabs)
 */
import { ExpoPushSender } from "../adapters/push/expo.js";
import type { PushSender } from "../adapters/push/port.js";
import { ElevenLabsVoice } from "../adapters/voice/elevenlabs.js";
import type { VoiceAdapter } from "../adapters/voice/port.js";
import { VoiceboxVoice } from "../adapters/voice/voicebox.js";
import type { ApprovalSources } from "../owner/phone_api/approvals.js";
import { PushNotifier } from "../owner/push/notifier.js";

export interface PushVoiceSettings {
	readonly push: "off" | "expo";
	readonly expo_access_token: string | undefined;
	readonly push_every_ms: number;
	readonly voice:
		| { readonly kind: "off" }
		| { readonly kind: "voicebox"; readonly port: number }
		| {
				readonly kind: "elevenlabs";
				readonly api_key: string;
				readonly voice_id: string;
		  };
}

export const DEFAULT_PUSH_EVERY_MS = 20_000;

const portOf = (value: string | undefined): number | undefined =>
	value !== undefined &&
	/^\d{1,5}$/.test(value) &&
	Number(value) > 0 &&
	Number(value) < 65_536
		? Number(value)
		: undefined;

/** The settings and the problems found, by name only. */
export function pushVoiceSettings(
	env: Readonly<Record<string, string | undefined>>,
): { settings: PushVoiceSettings; problems: string[] } {
	const problems: string[] = [];
	const push = env.PHONE_PUSH || "off";
	if (push !== "off" && push !== "expo")
		problems.push("PHONE_PUSH is off or expo");
	const token = env.EXPO_ACCESS_TOKEN || undefined;
	if (token !== undefined && !/^[\x21-\x7e]{20,400}$/.test(token))
		problems.push("EXPO_ACCESS_TOKEN is not an Expo access token");
	const everyRaw = env.PHONE_PUSH_EVERY_MS || String(DEFAULT_PUSH_EVERY_MS);
	const every = /^\d{4,6}$/.test(everyRaw) ? Number(everyRaw) : Number.NaN;
	if (!(every >= 5_000 && every <= 300_000))
		problems.push("PHONE_PUSH_EVERY_MS is 5000 to 300000");
	const kind = env.PHONE_VOICE || "off";
	let voice: PushVoiceSettings["voice"] = { kind: "off" };
	if (kind === "voicebox") {
		const port = portOf(env.VOICEBOX_PORT);
		if (port === undefined)
			problems.push("PHONE_VOICE=voicebox needs VOICEBOX_PORT");
		else voice = { kind, port };
	} else if (kind === "elevenlabs") {
		const api_key = env.ELEVENLABS_API_KEY ?? "";
		const voice_id = env.ELEVENLABS_VOICE_ID ?? "";
		if (api_key === "")
			problems.push("PHONE_VOICE=elevenlabs needs ELEVENLABS_API_KEY");
		if (voice_id === "")
			problems.push("PHONE_VOICE=elevenlabs needs ELEVENLABS_VOICE_ID");
		if (api_key !== "" && voice_id !== "") voice = { kind, api_key, voice_id };
	} else if (kind !== "off")
		problems.push("PHONE_VOICE is off, voicebox or elevenlabs");
	return {
		settings: {
			push: push === "expo" ? "expo" : "off",
			expo_access_token: token,
			push_every_ms: Number.isFinite(every) ? every : DEFAULT_PUSH_EVERY_MS,
			voice,
		},
		problems,
	};
}

export function voiceOf(settings: PushVoiceSettings): VoiceAdapter | undefined {
	const v = settings.voice;
	if (v.kind === "voicebox")
		return new VoiceboxVoice({ baseUrl: `http://127.0.0.1:${v.port}` });
	if (v.kind === "elevenlabs")
		return new ElevenLabsVoice({ apiKey: v.api_key, voiceId: v.voice_id });
	return undefined;
}

export function notifierOf(
	settings: PushVoiceSettings,
	sources: ApprovalSources,
	logger: PushNotifierLogger | undefined,
	sender?: PushSender,
): PushNotifier | undefined {
	if (settings.push !== "expo") return undefined;
	return new PushNotifier({
		sources,
		sender:
			sender ?? new ExpoPushSender({ accessToken: settings.expo_access_token }),
		...(logger === undefined ? {} : { logger }),
	});
}

export interface PushNotifierLogger {
	warn(fields: Record<string, unknown>, message: string): void;
}
