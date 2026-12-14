import { AudioQuality, IOSOutputFormat, type RecordingOptions } from "expo-audio";
import { Platform } from "react-native";
import type { AudioUpload } from "../api/pushvoice";

/*
 * Hold-to-talk (contract "pushvoice", D-158). An iPhone records 16 kHz mono WAV (linear PCM), which
 * every voice on the computer can hear, including the local voice box; Android cannot write WAV, so it
 * records AAC in an M4A, which ElevenLabs hears and the voice box refuses. A minute at most.
 */

/** The longest recording; the computer refuses longer (it reads the length from the file). */
export const MAX_SECONDS = 60;
/** A press shorter than this is a slip: nothing is sent. */
export const MIN_HOLD_MS = 500;

export const RECORDING: RecordingOptions = {
	extension: ".m4a",
	sampleRate: 16_000,
	numberOfChannels: 1,
	bitRate: 32_000,
	// The level drives the voice screen's indicator (D-170); it is not sent anywhere.
	isMeteringEnabled: true,
	android: { extension: ".m4a", outputFormat: "mpeg4", audioEncoder: "aac", sampleRate: 16_000, maxFileSize: 2_000_000 },
	ios: {
		extension: ".wav",
		outputFormat: IOSOutputFormat.LINEARPCM,
		audioQuality: AudioQuality.MEDIUM,
		sampleRate: 16_000,
		linearPCMBitDepth: 16,
		linearPCMIsBigEndian: false,
		linearPCMIsFloat: false,
	},
	web: { mimeType: "audio/webm", bitsPerSecond: 32_000 },
};

/** The recording as the computer takes it, by the file's own extension. */
export function uploadOf(uri: string): AudioUpload | null {
	if (/\.wav$/i.test(uri)) return { uri, name: "voice.wav", type: "audio/wav" };
	if (/\.m4a$/i.test(uri)) return { uri, name: "voice.m4a", type: "audio/mp4" };
	return null;
}

export const VOICE_WORDS = {
	denied: "Gandalf needs the microphone to hear you. Turn it on for Gandalf in the phone's Settings, or type instead.",
	web: "Hold-to-talk works in the phone app. Type here instead.",
	short: "Hold the mic while you talk, then let go.",
	failed: "The phone couldn't record. Try again, or type.",
	off: "Voice is off on the computer. Type instead.",
	nothing: "Gandalf didn't catch any words. Try again a little closer to the phone.",
} as const;

export const voiceOnThisPlatform = Platform.OS !== "web";

/**
 * Words that sound like approving something. Saying them does not approve anything: the screen says
 * so before the owner sends them (approvals stay a tap and Face ID).
 */
export function soundsLikeApproval(text: string): boolean {
	return /\b(approve[ds]?|approving|go ahead|send (it|them)|yes|ok(ay)?|confirm(ed)?|accept(ed)?)\b/i.test(text);
}

/**
 * A recorder's level (decibels, about -60 quiet to 0 loud) as 0..1 for the voice screen, or null
 * when the recorder gives none (then the screen shows a calm pulse instead).
 */
export function levelOf(metering: unknown): number | null {
	if (typeof metering !== "number" || !Number.isFinite(metering)) return null;
	const clamped = Math.max(-60, Math.min(0, metering));
	return Math.round(((clamped + 60) / 60) * 100) / 100;
}
