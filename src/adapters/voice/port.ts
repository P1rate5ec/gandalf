/**
 * Speech in and speech out, behind the cascaded voice design. The brain still
 * speaks text and checks it. A transport calls this adapter to render that
 * text, or to turn audio into text before the brain sees it. No vendor SDK.
 */

export interface SpeechSynthesisRequest {
	readonly text: string;
	readonly signal: AbortSignal;
}

export interface SpeechTranscriptionRequest {
	readonly audio: Uint8Array;
	readonly signal: AbortSignal;
}

export interface VoiceAdapter {
	synthesize(request: SpeechSynthesisRequest): Promise<Uint8Array>;
	transcribe(request: SpeechTranscriptionRequest): Promise<string>;
}

export class VoiceAdapterError extends Error {
	constructor(readonly kind: "unavailable" | "refused" | "bad_audio") {
		super("voice adapter failed");
		this.name = "VoiceAdapterError";
	}
}
