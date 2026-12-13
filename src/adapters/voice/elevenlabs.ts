import {
	type SpeechMediaType,
	type VoiceAdapter,
	VoiceAdapterError,
} from "./port.js";

/**
 * ElevenLabs text-to-speech and speech-to-text. The key is read from the
 * constructor (the environment at the edge) and sent only as the xi-api-key
 * header. It is not placed in a URL, a log line, or an error.
 *
 * The speech-to-text path posts the audio and returns the transcript text.
 * Tests pass a fake fetch. A live call needs ELEVENLABS_API_KEY and is not
 * made from the test suite.
 */

const TTS_URL = "https://api.elevenlabs.io/v1/text-to-speech";
const STT_URL = "https://api.elevenlabs.io/v1/speech-to-text";

export class ElevenLabsVoice implements VoiceAdapter {
	constructor(
		private readonly options: {
			readonly apiKey: string;
			readonly voiceId: string;
			readonly sttModel?: string;
			readonly fetchImpl?: typeof fetch;
		},
	) {}

	async synthesize(request: {
		text: string;
		signal: AbortSignal;
	}): Promise<Uint8Array> {
		const fetchImpl = this.options.fetchImpl ?? fetch;
		let response: Response;
		try {
			response = await fetchImpl(
				`${TTS_URL}/${encodeURIComponent(this.options.voiceId)}`,
				{
					method: "POST",
					signal: request.signal,
					headers: {
						"xi-api-key": this.options.apiKey,
						"content-type": "application/json",
						accept: "audio/mpeg",
					},
					body: JSON.stringify({
						text: request.text,
						model_id: "eleven_multilingual_v2",
					}),
				},
			);
		} catch {
			throw new VoiceAdapterError("unavailable");
		}
		if (!response.ok) throw new VoiceAdapterError("unavailable");
		return new Uint8Array(await response.arrayBuffer());
	}

	async transcribe(request: {
		audio: Uint8Array;
		signal: AbortSignal;
		media_type?: SpeechMediaType;
	}): Promise<string> {
		const fetchImpl = this.options.fetchImpl ?? fetch;
		const body = new FormData();
		const copy = new ArrayBuffer(request.audio.byteLength);
		new Uint8Array(copy).set(request.audio);
		const m4a = request.media_type === "audio/mp4";
		body.set(
			"file",
			new Blob([copy], { type: m4a ? "audio/mp4" : "audio/wav" }),
			m4a ? "audio.m4a" : "audio.wav",
		);
		body.set("model_id", this.options.sttModel ?? "scribe_v1");
		let response: Response;
		try {
			response = await fetchImpl(STT_URL, {
				method: "POST",
				signal: request.signal,
				headers: { "xi-api-key": this.options.apiKey },
				body,
			});
		} catch {
			throw new VoiceAdapterError("unavailable");
		}
		if (!response.ok) throw new VoiceAdapterError("bad_audio");
		const parsed = (await response.json()) as { text?: unknown };
		if (typeof parsed.text !== "string")
			throw new VoiceAdapterError("bad_audio");
		return parsed.text;
	}
}
