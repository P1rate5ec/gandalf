import { type AudioPlayer, createAudioPlayer } from "expo-audio";
import type { AudioSourceSpec } from "../api/pushvoice";

// Reading an answer aloud (lane pushvoice, D-158): the computer's voice says the finished answer of
// a request the owner made by voice, when he turned that on in Settings. One at a time; the bearer
// token goes in a header, never in the address.

let current: AudioPlayer | null = null;

export function stopSpeaking(): void {
	if (!current) return;
	try {
		current.pause();
		current.remove();
	} catch {
		// Already gone.
	}
	current = null;
}

/** Plays it; false when it could not start (the screen still shows the answer). */
export function speak(source: AudioSourceSpec | null): boolean {
	if (!source) return false;
	stopSpeaking();
	try {
		const player = createAudioPlayer({ uri: source.uri, headers: source.headers });
		current = player;
		player.addListener("playbackStatusUpdate", (status) => {
			if (status.didJustFinish && current === player) stopSpeaking();
		});
		player.play();
		return true;
	} catch {
		stopSpeaking();
		return false;
	}
}
