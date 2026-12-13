import { deflateSync } from "node:zlib";

/** The smallest bytes that are recognisably each kind of photo (no picture in them). */
export const JPEG = Buffer.concat([
	Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
	Buffer.from("JFIF\0"),
	Buffer.alloc(24),
	Buffer.from([0xff, 0xd9]),
]);
export const PNG = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.from([0, 0, 0, 13]),
	Buffer.from("IHDR"),
	Buffer.alloc(17),
]);
export const WEBP = Buffer.concat([
	Buffer.from("RIFF"),
	Buffer.from([20, 0, 0, 0]),
	Buffer.from("WEBPVP8 "),
	Buffer.alloc(16),
]);

/*
 * Whole small photos that carry metadata (a comment, EXIF, text chunks) holding `secret`, for
 * the paths that clean a photo before it is kept or served.
 */
const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
function pngChunk(type: string, body: Buffer): Buffer {
	const data = Buffer.concat([Buffer.from(type, "latin1"), body]);
	let crc = 0xffffffff;
	for (const b of data)
		crc = (crcTable[(crc ^ b) & 255] as number) ^ (crc >>> 8);
	const out = Buffer.alloc(data.length + 8);
	out.writeUInt32BE(body.length, 0);
	data.copy(out, 4);
	out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
	return out;
}
export function pngWithMetadata(secret: string): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(1, 0);
	ihdr.writeUInt32BE(1, 4);
	ihdr[8] = 8;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		pngChunk("IHDR", ihdr),
		pngChunk("tEXt", Buffer.from(`Comment\0${secret}`)),
		pngChunk("eXIf", Buffer.from(secret)),
		pngChunk("IDAT", deflateSync(Buffer.from([0, 0]))),
		pngChunk("IEND", Buffer.alloc(0)),
	]);
}
const segment = (marker: number, body: Buffer) => {
	const len = Buffer.alloc(2);
	len.writeUInt16BE(body.length + 2);
	return Buffer.concat([Buffer.from([0xff, marker]), len, body]);
};
export function jpegWithMetadata(secret: string): Buffer {
	return Buffer.concat([
		Buffer.from([0xff, 0xd8]),
		segment(0xe0, Buffer.from("JFIF\0")),
		segment(
			0xe1,
			Buffer.concat([Buffer.from("Exif\0\0MM"), Buffer.from(secret)]),
		),
		segment(0xfe, Buffer.from(secret)),
		segment(0xdb, Buffer.alloc(65)),
		segment(0xc0, Buffer.from([8, 0, 16, 0, 16, 1, 1, 0x11, 0])),
		segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
		Buffer.from([0x12, 0xff, 0x00, 0x34]),
		Buffer.from([0xff, 0xd9]),
	]);
}
