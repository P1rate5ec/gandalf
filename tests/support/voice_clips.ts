// Recordings as the phone makes them (lane pushvoice): a WAV of silence and an M4A whose movie header
// says how long it is. Only the parts the server reads are real; the sound is zeros.

/** A 16-bit mono PCM WAV of `ms` milliseconds at `rate` samples per second. */
export function wavClip(ms: number, rate = 16_000): Uint8Array {
	const data = Math.round((rate * 2 * ms) / 1000);
	const b = new Uint8Array(44 + data);
	const v = new DataView(b.buffer);
	const put = (at: number, text: string) => {
		for (let i = 0; i < text.length; i += 1) b[at + i] = text.charCodeAt(i);
	};
	put(0, "RIFF");
	v.setUint32(4, 36 + data, true);
	put(8, "WAVE");
	put(12, "fmt ");
	v.setUint32(16, 16, true);
	v.setUint16(20, 1, true);
	v.setUint16(22, 1, true);
	v.setUint32(24, rate, true);
	v.setUint32(28, rate * 2, true);
	v.setUint16(32, 2, true);
	v.setUint16(34, 16, true);
	put(36, "data");
	v.setUint32(40, data, true);
	return b;
}

function box(type: string, body: Uint8Array): Uint8Array {
	const b = new Uint8Array(8 + body.length);
	new DataView(b.buffer).setUint32(0, b.length);
	for (let i = 0; i < 4; i += 1) b[4 + i] = type.charCodeAt(i);
	b.set(body, 8);
	return b;
}

const join = (...parts: Uint8Array[]) => {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
};

/** An M4A (ftyp, mdat, then moov with a version 0 or 1 mvhd) of `ms` milliseconds. */
export function m4aClip(ms: number, version: 0 | 1 = 0): Uint8Array {
	const ftyp = box(
		"ftyp",
		new TextEncoder().encode("M4A \0\0\0\0M4A mp42isom"),
	);
	const mdat = box("mdat", new Uint8Array(256));
	const scale = 44_100;
	const duration = Math.round((ms / 1000) * scale);
	let mvhd: Uint8Array;
	if (version === 0) {
		const body = new Uint8Array(100);
		const v = new DataView(body.buffer);
		v.setUint32(12, scale);
		v.setUint32(16, duration);
		mvhd = box("mvhd", body);
	} else {
		const body = new Uint8Array(112);
		body[0] = 1;
		const v = new DataView(body.buffer);
		v.setUint32(20, scale);
		v.setBigUint64(24, BigInt(duration));
		mvhd = box("mvhd", body);
	}
	return join(
		ftyp,
		mdat,
		box("moov", join(mvhd, box("trak", new Uint8Array(8)))),
	);
}
