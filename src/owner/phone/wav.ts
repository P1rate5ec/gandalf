/**
 * Whether an upload is one whole utterance as the phone records it (D-139): a RIFF/WAVE file of
 * 16-bit PCM, mono, 16 kHz, whose header lengths agree with its bytes. A file cut off by the
 * network, padded, or in another format is not whole, and nothing of it is heard.
 */
export const WAV_RATE = 16_000;

export function isWholeWav(bytes: Uint8Array): boolean {
	const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (b.length < 44) return false;
	if (b.toString("ascii", 0, 4) !== "RIFF") return false;
	if (b.toString("ascii", 8, 12) !== "WAVE") return false;
	if (b.readUInt32LE(4) + 8 !== b.length) return false;
	let fmt = false;
	let data = false;
	let at = 12;
	while (at + 8 <= b.length) {
		const id = b.toString("ascii", at, at + 4);
		const size = b.readUInt32LE(at + 4);
		const body = at + 8;
		if (body + size > b.length) return false;
		if (id === "fmt ") {
			if (fmt || size < 16) return false;
			const format = b.readUInt16LE(body);
			const channels = b.readUInt16LE(body + 2);
			const rate = b.readUInt32LE(body + 4);
			const bits = b.readUInt16LE(body + 14);
			if (format !== 1 || channels !== 1 || rate !== WAV_RATE || bits !== 16)
				return false;
			fmt = true;
		} else if (id === "data") {
			if (!fmt || data || size === 0 || size % 2 !== 0) return false;
			data = true;
		}
		at = body + size + (size % 2);
	}
	return fmt && data && at === b.length;
}
