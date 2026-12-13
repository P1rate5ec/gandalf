import {
	type SpeechMediaType,
	type VoiceAdapter,
	VoiceAdapterError,
} from "./port.js";

/**
 * The local voice box (scripts/voicebox/voicebox.py): Whisper hears and Kokoro speaks, on this
 * machine. Only a loopback address is accepted, so audio cannot be sent anywhere else by a
 * setting. Nothing of the request or the answer is placed in an error.
 */

/** A clip the recogniser itself calls likely silence is nothing said, whatever words it guessed. */
export const NO_SPEECH_THRESHOLD = 0.6;

const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

export class VoiceboxVoice implements VoiceAdapter {
	private readonly fetchImpl: typeof fetch;

	constructor(
		private readonly options: {
			readonly baseUrl: string;
			readonly fetchImpl?: typeof fetch;
		},
	) {
		if (!LOOPBACK.test(options.baseUrl))
			throw new Error("the voice box address must be loopback");
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async synthesize(request: {
		text: string;
		signal: AbortSignal;
	}): Promise<Uint8Array> {
		const response = await this.post(
			"/tts",
			JSON.stringify({ text: request.text }),
			"application/json",
			request.signal,
		);
		return new Uint8Array(await response.arrayBuffer());
	}

	async transcribe(request: {
		audio: Uint8Array;
		signal: AbortSignal;
		media_type?: SpeechMediaType;
	}): Promise<string> {
		// The voice box reads WAV only (soundfile): anything else is refused here, not sent.
		if (request.media_type !== undefined && request.media_type !== "audio/wav")
			throw new VoiceAdapterError("bad_audio");
		const copy = new Uint8Array(request.audio);
		const response = await this.post("/stt", copy, "audio/wav", request.signal);
		let body: { text?: unknown; no_speech?: unknown } | null;
		try {
			body = (await response.json()) as typeof body;
		} catch {
			throw new VoiceAdapterError("bad_audio");
		}
		if (typeof body?.text !== "string")
			throw new VoiceAdapterError("bad_audio");
		return typeof body.no_speech === "number" &&
			body.no_speech > NO_SPEECH_THRESHOLD
			? ""
			: body.text;
	}

	private async post(
		path: string,
		body: string | Uint8Array<ArrayBuffer>,
		type: string,
		signal: AbortSignal,
	): Promise<Response> {
		let response: Response;
		try {
			response = await this.fetchImpl(`${this.options.baseUrl}${path}`, {
				method: "POST",
				headers: { "content-type": type },
				body,
				signal,
			});
		} catch {
			throw new VoiceAdapterError("unavailable");
		}
		if (!response.ok) throw new VoiceAdapterError("unavailable");
		return response;
	}
}
