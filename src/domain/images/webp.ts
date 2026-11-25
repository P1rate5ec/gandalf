import { tooLarge } from "./size.js";

/** Flags of VP8X that announce a profile, EXIF or XMP; their chunks are dropped. */
const META_FLAGS = 0x20 | 0x08 | 0x04;
const ANIMATED = 0x02;

export function cleanWebp(file: Buffer): Buffer | null {
	const size = file.readUInt32LE(4) + 8;
	if (size > file.length || size < 20) return null;
	const kept: Buffer[] = [];
	let hasPicture = false;
	let at = 12;
	while (at + 8 <= size) {
		const type = file.toString("latin1", at, at + 4);
		const length = file.readUInt32LE(at + 4);
		const end = at + 8 + length + (length % 2);
		if (end > size) return null;
		const part = Buffer.from(file.subarray(at, end));
		if (type === "ANIM" || type === "ANMF") return null;
		if (type === "VP8X") {
			if (length < 10 || ((part[8] as number) & ANIMATED) !== 0) return null;
			if (tooLarge(part.readUIntLE(12, 3) + 1, part.readUIntLE(15, 3) + 1))
				return null;
			part[8] = (part[8] as number) & ~META_FLAGS;
			kept.push(part);
		}
		if (type === "VP8 " || type === "VP8L") {
			hasPicture = true;
			kept.push(part);
		}
		if (type === "ALPH") kept.push(part);
		at = end;
	}
	if (!hasPicture) return null;
	const body = Buffer.concat(kept);
	const head = Buffer.from("RIFF\0\0\0\0WEBP", "latin1");
	head.writeUInt32LE(body.length + 4, 4);
	return Buffer.concat([head, body]);
}
