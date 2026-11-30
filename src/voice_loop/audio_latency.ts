/**
 * Time to first audio without a paid speech service. A turn's first audio is the first `say`
 * line (measured by the robot caller) plus the time its voice takes to synthesize that line.
 * DelayedVoice stands in for the voice: its only cost is a delay on the injected clock, so
 * what it shows is the harness's arithmetic, never a real voice's speed.
 */
import type { LatencyRecorder } from "./latency_recorder.js";

/**
 * The shape of the voice port, declared here: the harness imports nothing of the project but
 * its own folder, so any adapter of that port fits it by its shape.
 */
export interface SpeechVoice {
	synthesize(request: {
		readonly text: string;
		readonly signal: AbortSignal;
	}): Promise<Uint8Array>;
	transcribe(request: {
		readonly audio: Uint8Array;
		readonly signal: AbortSignal;
	}): Promise<string>;
}

export interface AudioClock {
	now(): number;
	sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export class DelayedVoice implements SpeechVoice {
	constructor(
		private readonly options: {
			readonly synthesizeMs: number | ((text: string) => number);
			readonly transcribeMs?: number;
			readonly clock: AudioClock;
		},
	) {}

	async synthesize(request: {
		readonly text: string;
		readonly signal: AbortSignal;
	}): Promise<Uint8Array> {
		const { synthesizeMs, clock } = this.options;
		const ms =
			typeof synthesizeMs === "function"
				? synthesizeMs(request.text)
				: synthesizeMs;
		await clock.sleep(ms, request.signal);
		// The same text gives the same bytes, and never none.
		return new TextEncoder().encode(`audio:${request.text}`);
	}

	/** Nothing was recorded, so nothing is heard. */
	async transcribe(request: {
		readonly audio: Uint8Array;
		readonly signal: AbortSignal;
	}): Promise<string> {
		await this.options.clock.sleep(
			this.options.transcribeMs ?? 0,
			request.signal,
		);
		return "";
	}
}

/** Throws a RangeError for a duration that is negative or not finite; nothing is recorded. */
export function recordFirstAudio(
	recorder: LatencyRecorder,
	sample: { readonly first_say_ms: number; readonly synth_ms: number },
): void {
	for (const [name, value] of Object.entries(sample))
		if (!(Number.isFinite(value) && value >= 0))
			throw new RangeError(`${name} is a finite duration, zero or more`);
	recorder.recordFirstAudio(sample.first_say_ms + sample.synth_ms);
}
