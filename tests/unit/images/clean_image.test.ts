import { deflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { cleanImage, sniffImage } from "../../../src/domain/images/index.js";

const SECRET = "GPS-43.6532,-79.3832";
const seg = (marker: number, body: Buffer) => {
	const len = Buffer.alloc(2);
	len.writeUInt16BE(body.length + 2);
	return Buffer.concat([Buffer.from([0xff, marker]), len, body]);
};
function exif(orientation: number): Buffer {
	const tiff = Buffer.alloc(26 + SECRET.length);
	tiff.write("MM", 0, "latin1");
	tiff.writeUInt16BE(42, 2);
	tiff.writeUInt32BE(8, 4);
	tiff.writeUInt16BE(1, 8);
	tiff.writeUInt16BE(0x0112, 10);
	tiff.writeUInt16BE(3, 12);
	tiff.writeUInt32BE(1, 14);
	tiff.writeUInt16BE(orientation, 18);
	tiff.write(SECRET, 26, "latin1");
	return Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
}
const SOF = seg(0xc0, Buffer.from([8, 0, 16, 0, 16, 1, 1, 0x11, 0]));
const SOS = seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
const SCAN = Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]);
function jpeg(orientation = 6, tail = Buffer.from(`MOTION ${SECRET}`)): Buffer {
	return Buffer.concat([
		Buffer.from([0xff, 0xd8]),
		seg(0xe0, Buffer.from(`JFIF\0${SECRET}`)),
		seg(0xe1, exif(orientation)),
		seg(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${SECRET}`)),
		seg(0xe2, Buffer.from(`MPF\0${SECRET}`)),
		seg(0xfe, Buffer.from(SECRET)),
		seg(0xdb, Buffer.alloc(65)),
		SOF,
		SOS,
		SCAN,
		// A comment between two scans (progressive files).
		seg(0xfe, Buffer.from(SECRET)),
		SOS,
		SCAN,
		Buffer.from([0xff, 0xd9]),
		tail,
	]);
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
function chunk(type: string, body: Buffer): Buffer {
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
function png(width = 1, height = 1): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", ihdr),
		chunk("tEXt", Buffer.from(`Comment\0${SECRET}`)),
		chunk("eXIf", Buffer.from(SECRET)),
		chunk("gAMA", Buffer.alloc(4, 1)),
		chunk("IDAT", deflateSync(Buffer.from([0, 0]))),
		chunk("IEND", Buffer.alloc(0)),
		Buffer.from(SECRET),
	]);
}
function riff(...chunks: [string, Buffer][]): Buffer {
	const body = Buffer.concat(
		chunks.map(([type, data]) => {
			const head = Buffer.alloc(8);
			head.write(type, 0, "latin1");
			head.writeUInt32LE(data.length, 4);
			return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
		}),
	);
	const head = Buffer.alloc(12);
	head.write("RIFF", 0, "latin1");
	head.writeUInt32LE(body.length + 4, 4);
	head.write("WEBP", 8, "latin1");
	return Buffer.concat([head, body]);
}
const webp = () =>
	riff(
		["VP8X", Buffer.from([0x2c, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
		["ICCP", Buffer.from(SECRET)],
		["VP8L", Buffer.from([0x2f, 1, 2])],
		["EXIF", Buffer.from(SECRET)],
		["XMP ", Buffer.from(SECRET)],
	);

describe("what a file is, by its first bytes only", () => {
	test("the three kinds, and nothing else", () => {
		expect(sniffImage(jpeg())).toBe("image/jpeg");
		expect(sniffImage(png())).toBe("image/png");
		expect(sniffImage(webp())).toBe("image/webp");
		for (const other of [
			"<svg xmlns='x'></svg>",
			"GIF89a....",
			"%PDF-1.7",
			"<html>",
			"",
			"\xff\xd8",
		])
			expect(sniffImage(Buffer.from(other, "latin1"))).toBeNull();
	});
});

describe("metadata is removed", () => {
	test.each([
		["jpeg", jpeg()],
		["png", png()],
		["webp", webp()],
	])("%s keeps its picture and loses everything said about it", (_n, file) => {
		const cleaned = cleanImage(file);
		if (!cleaned.ok) throw new Error(cleaned.error);
		expect(cleaned.value.data.includes(SECRET)).toBe(false);
		expect(cleaned.value.data.length).toBeLessThan(file.length);
		expect(sniffImage(cleaned.value.data)).toBe(cleaned.value.media_type);
		// Cleaning what is clean changes nothing.
		const again = cleanImage(cleaned.value.data);
		expect(again.ok && again.value.data.equals(cleaned.value.data)).toBe(true);
	});
	test("a JPEG keeps its turn, and only that", () => {
		const cleaned = cleanImage(jpeg(6));
		if (!cleaned.ok) throw new Error(cleaned.error);
		expect(cleaned.value.data.includes(Buffer.from("Exif\0\0"))).toBe(true);
		expect(cleaned.value.data.includes(SCAN)).toBe(true);
		const upright = cleanImage(jpeg(1));
		if (!upright.ok) throw new Error(upright.error);
		expect(upright.value.data.includes("Exif")).toBe(false);
	});
	test("a WebP says it has no EXIF, XMP or profile", () => {
		const cleaned = cleanImage(webp());
		if (!cleaned.ok) throw new Error(cleaned.error);
		const at = cleaned.value.data.indexOf("VP8X");
		expect((cleaned.value.data[at + 8] as number) & 0x2c).toBe(0);
	});
});

describe("what cannot be read is refused", () => {
	test.each([
		["a cut JPEG", jpeg().subarray(0, 120)],
		["a JPEG with no picture", Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
		["a cut PNG", png().subarray(0, 60)],
		["a PNG as wide as a street", png(200_000, 4)],
		["a cut WebP", webp().subarray(0, 40)],
		[
			"an animated WebP",
			riff(["ANIM", Buffer.alloc(6)], ["ANMF", Buffer.alloc(16)]),
		],
		["text", Buffer.from("hello")],
	])("%s", (_name, file) => {
		expect(cleanImage(file).ok).toBe(false);
	});
	test("random damage never throws", () => {
		const base = [jpeg(), png(), webp()];
		let seed = 7;
		const next = () => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed;
		};
		for (let i = 0; i < 3000; i++) {
			const file = Buffer.from(base[i % 3] as Buffer);
			for (let k = 0; k < 3; k++) file[next() % file.length] = next() & 255;
			expect(() => cleanImage(file)).not.toThrow();
		}
	});
});
