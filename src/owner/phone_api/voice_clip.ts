import type { SpeechMediaType } from "../../adapters/voice/port.js";

/*
 * A recording the phone sends to be heard (D-158): WAV (an iPhone records linear PCM) or M4A
 * (MPEG-4 with AAC, Android). Its length is read from the file itself, never taken from the phone:
 * the WAV data chunk over its byte rate, or the MPEG-4 movie header's duration over its time scale.
 * A clip whose length cannot be read is refused (fail closed).
 */

/** The longest recording heard, and the most bytes taken (60 s of 16 kHz mono 16-bit WAV is 1.9 MB). */
export const MAX_VOICE_SECONDS = 60;
export const MAX_VOICE_BYTES = 2_500_000;
/** Shorter than this is a slip of the thumb: nothing is sent to be heard. */
export const MIN_VOICE_MS = 300;

export interface VoiceClip {
	readonly media_type: SpeechMediaType;
	readonly duration_ms: number;
}

const ascii = (b: Uint8Array, at: number, n: number): string =>
	at + n > b.length ? "" : String.fromCharCode(...b.subarray(at, at + n));

const view = (b: Uint8Array) =>
	new DataView(b.buffer, b.byteOffset, b.byteLength);

function wavMs(b: Uint8Array): number | undefined {
	if (ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WAVE") return undefined;
	const v = view(b);
	let at = 12;
	let byteRate: number | undefined;
	let format: number | undefined;
	while (at + 8 <= b.length) {
		const id = ascii(b, at, 4);
		const size = v.getUint32(at + 4, true);
		const body = at + 8;
		if (id === "fmt " && size >= 16 && body + 16 <= b.length) {
			format = v.getUint16(body, true);
			byteRate = v.getUint32(body + 8, true);
		}
		if (id === "data") {
			// 1: PCM, 3: float, 0xFFFE: extensible. Anything compressed is not read here.
			if (byteRate === undefined || byteRate === 0) return undefined;
			if (format !== 1 && format !== 3 && format !== 0xfffe) return undefined;
			const bytes = Math.min(size, b.length - body);
			return Math.round((bytes / byteRate) * 1000);
		}
		at = body + size + (size % 2);
	}
	return undefined;
}

/** The boxes inside [start, end): type, body start, end. */
function* boxes(
	b: Uint8Array,
	start: number,
	end: number,
): Generator<{ type: string; body: number; end: number }> {
	const v = view(b);
	let at = start;
	while (at + 8 <= end) {
		let size = v.getUint32(at);
		const type = ascii(b, at + 4, 4);
		let body = at + 8;
		if (size === 1) {
			if (at + 16 > end) return;
			const big = v.getBigUint64(at + 8);
			if (big > BigInt(end - at)) return;
			size = Number(big);
			body = at + 16;
		} else if (size === 0) size = end - at;
		if (size < body - at || at + size > end) return;
		yield { type, body, end: at + size };
		at += size;
	}
}

function m4aMs(b: Uint8Array): number | undefined {
	if (ascii(b, 4, 4) !== "ftyp") return undefined;
	const v = view(b);
	for (const box of boxes(b, 0, b.length)) {
		if (box.type !== "moov") continue;
		for (const inner of boxes(b, box.body, box.end)) {
			if (inner.type !== "mvhd") continue;
			const version = b[inner.body];
			const at = inner.body + 4;
			let scale: number;
			let duration: number;
			if (version === 1) {
				if (at + 28 > inner.end) return undefined;
				scale = v.getUint32(at + 16);
				duration = Number(v.getBigUint64(at + 20));
			} else {
				if (at + 16 > inner.end) return undefined;
				scale = v.getUint32(at + 8);
				duration = v.getUint32(at + 12);
			}
			if (scale === 0 || !Number.isFinite(duration)) return undefined;
			return Math.round((duration / scale) * 1000);
		}
	}
	return undefined;
}

export type ClipRefusal = "not_audio" | "too_long" | "too_short";

/** What the bytes are and how long they last, or why they are refused. */
export function readClip(
	b: Uint8Array,
): { ok: true; clip: VoiceClip } | { ok: false; why: ClipRefusal } {
	const wav = wavMs(b);
	const ms = wav ?? m4aMs(b);
	if (ms === undefined) return { ok: false, why: "not_audio" };
	if (ms > MAX_VOICE_SECONDS * 1000 + 500)
		return { ok: false, why: "too_long" };
	if (ms < MIN_VOICE_MS) return { ok: false, why: "too_short" };
	return {
		ok: true,
		clip: {
			media_type: wav === undefined ? "audio/mp4" : "audio/wav",
			duration_ms: ms,
		},
	};
}

/** What a voice adapter's speech is, by its first bytes; undefined: not something the phone plays. */
export function speechType(
	b: Uint8Array,
): "audio/wav" | "audio/mpeg" | undefined {
	if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WAVE")
		return "audio/wav";
	if (ascii(b, 0, 3) === "ID3") return "audio/mpeg";
	// An MPEG audio frame sync.
	if (b.length >= 2 && b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0)
		return "audio/mpeg";
	return undefined;
}
