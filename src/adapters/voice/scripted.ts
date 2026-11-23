import type { VoiceAdapter } from "./port.js";

/** A voice adapter with no network. Tests and the simulator use this. */
export class ScriptedVoice implements VoiceAdapter {
	readonly spoken: string[] = [];

	constructor(private readonly transcript = "") {}

	async synthesize(request: {
		text: string;
		signal: AbortSignal;
	}): Promise<Uint8Array> {
		this.spoken.push(request.text);
		return new Uint8Array([0x49, 0x44, 0x33]);
	}

	async transcribe(): Promise<string> {
		return this.transcript;
	}
}
