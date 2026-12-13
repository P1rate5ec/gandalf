// Lane pushvoice (D-158): the phone sends WAV (iPhone) or M4A (Android). The voice box reads WAV only
// and refuses M4A before sending; ElevenLabs is told which one it gets.
import { describe, expect, it } from "vitest";
import { ElevenLabsVoice } from "../../../../src/adapters/voice/elevenlabs.js";
import { VoiceAdapterError } from "../../../../src/adapters/voice/port.js";
import { VoiceboxVoice } from "../../../../src/adapters/voice/voicebox.js";

const signal = new AbortController().signal;

describe("recordings from the phone", () => {
	it("the voice box refuses an M4A without sending it, and takes a WAV", async () => {
		const sent: string[] = [];
		const fetchImpl = (async (_url: string, init: RequestInit) => {
			sent.push(
				String((init.headers as Record<string, string>)["content-type"]),
			);
			return new Response(JSON.stringify({ text: "hi", no_speech: 0.1 }));
		}) as unknown as typeof fetch;
		const box = new VoiceboxVoice({
			baseUrl: "http://127.0.0.1:4399",
			fetchImpl,
		});
		await expect(
			box.transcribe({
				audio: new Uint8Array(8),
				signal,
				media_type: "audio/mp4",
			}),
		).rejects.toEqual(new VoiceAdapterError("bad_audio"));
		expect(sent).toEqual([]);
		expect(
			await box.transcribe({
				audio: new Uint8Array(8),
				signal,
				media_type: "audio/wav",
			}),
		).toBe("hi");
		expect(await box.transcribe({ audio: new Uint8Array(8), signal })).toBe(
			"hi",
		);
		expect(sent).toEqual(["audio/wav", "audio/wav"]);
	});

	it("ElevenLabs is sent an M4A as one, and a WAV as one", async () => {
		const files: { name: string; type: string }[] = [];
		const fetchImpl = (async (_url: string, init: RequestInit) => {
			const file = (init.body as FormData).get("file") as File;
			files.push({ name: file.name, type: file.type });
			return new Response(JSON.stringify({ text: "hello" }));
		}) as unknown as typeof fetch;
		const voice = new ElevenLabsVoice({ apiKey: "k", voiceId: "v", fetchImpl });
		await voice.transcribe({
			audio: new Uint8Array(4),
			signal,
			media_type: "audio/mp4",
		});
		await voice.transcribe({ audio: new Uint8Array(4), signal });
		expect(files).toEqual([
			{ name: "audio.m4a", type: "audio/mp4" },
			{ name: "audio.wav", type: "audio/wav" },
		]);
	});
});
