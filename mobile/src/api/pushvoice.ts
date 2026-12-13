// Contract section "pushvoice" (docs/mobile/api-contract.md, D-158): push alerts and hold-to-talk.

/** What the computer says about this phone's alerts (`GET /push`). */
export type PushStatus = {
	/** "on": the computer sends alerts (PHONE_PUSH=expo); "off": it keeps the token but sends nothing. */
	sending: "on" | "off";
	registered: boolean;
	urgent_only: boolean;
	platform: "ios" | "android" | null;
	/** Why the last token stopped, when none is live now. */
	dropped: "device_not_registered" | "unpaired" | "turned_off" | null;
};

/** What the computer's voice can do (`GET /voice`). */
export type VoiceStatus = {
	hear: boolean;
	speak: boolean;
	max_seconds: number;
	max_bytes: number;
	formats: string[];
};

/** A recording to be heard: a file on the phone (`uri`) or, in tests and on the web, its bytes. */
export type AudioUpload = {
	uri: string;
	name: string;
	type: "audio/wav" | "audio/mp4";
	blob?: Blob;
};

/** The words heard (`POST /voice/hear`): never acted on until the owner sends them himself. */
export type Heard = { text: string; seconds: number };

/** Where a spoken answer is fetched from: the address and the bearer header, never the token in a URL. */
export type AudioSourceSpec = { uri: string; headers: Record<string, string> };

export interface PushVoiceApi {
	pushStatus(): Promise<PushStatus>;
	registerPush(token: string, platform: "ios" | "android", urgentOnly: boolean): Promise<PushStatus>;
	pushSettings(urgentOnly: boolean): Promise<PushStatus>;
	pushOff(): Promise<PushStatus>;
	pushTest(): Promise<{ sent: true }>;
	voiceStatus(): Promise<VoiceStatus>;
	hear(clip: AudioUpload): Promise<Heard>;
	/** Null where there is nothing to fetch (the practice computer). */
	voiceReplySource(taskId: string): AudioSourceSpec | null;
}
