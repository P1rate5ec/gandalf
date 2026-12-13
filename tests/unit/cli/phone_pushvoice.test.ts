// Lane pushvoice (D-158): push and voice are off unless Bobby turns them on; problems by name only.
import { describe, expect, it } from "vitest";
import {
	DEFAULT_PUSH_EVERY_MS,
	pushVoiceSettings,
	voiceOf,
} from "../../../src/cli/phone_pushvoice.js";

const TOKEN = "expo-access-token-for-tests-only-0123456789";

describe("the phone API's push and voice settings", () => {
	it("are both off by default", () => {
		expect(pushVoiceSettings({})).toEqual({
			settings: {
				push: "off",
				expo_access_token: undefined,
				push_every_ms: DEFAULT_PUSH_EVERY_MS,
				voice: { kind: "off" },
			},
			problems: [],
		});
		expect(voiceOf(pushVoiceSettings({}).settings)).toBeUndefined();
	});

	it("turn on as Bobby sets them", () => {
		const { settings, problems } = pushVoiceSettings({
			PHONE_PUSH: "expo",
			EXPO_ACCESS_TOKEN: TOKEN,
			PHONE_PUSH_EVERY_MS: "30000",
			PHONE_VOICE: "voicebox",
			VOICEBOX_PORT: "4399",
		});
		expect(problems).toEqual([]);
		expect(settings).toMatchObject({
			push: "expo",
			expo_access_token: TOKEN,
			push_every_ms: 30_000,
			voice: { kind: "voicebox", port: 4399 },
		});
		expect(voiceOf(settings)).toBeDefined();
		const eleven = pushVoiceSettings({
			PHONE_VOICE: "elevenlabs",
			ELEVENLABS_API_KEY: "k",
			ELEVENLABS_VOICE_ID: "v",
		});
		expect(eleven.settings.voice.kind).toBe("elevenlabs");
	});

	it("name each problem, never a value", () => {
		const { problems } = pushVoiceSettings({
			PHONE_PUSH: "apns",
			EXPO_ACCESS_TOKEN: "short secret",
			PHONE_PUSH_EVERY_MS: "10",
			PHONE_VOICE: "elevenlabs",
		});
		expect(problems).toEqual([
			"PHONE_PUSH is off or expo",
			"EXPO_ACCESS_TOKEN is not an Expo access token",
			"PHONE_PUSH_EVERY_MS is 5000 to 300000",
			"PHONE_VOICE=elevenlabs needs ELEVENLABS_API_KEY",
			"PHONE_VOICE=elevenlabs needs ELEVENLABS_VOICE_ID",
		]);
		expect(problems.join(" ")).not.toContain("short secret");
		expect(pushVoiceSettings({ PHONE_VOICE: "voicebox" }).problems).toEqual([
			"PHONE_VOICE=voicebox needs VOICEBOX_PORT",
		]);
		expect(pushVoiceSettings({ PHONE_VOICE: "siri" }).problems).toEqual([
			"PHONE_VOICE is off, voicebox or elevenlabs",
		]);
	});
});
