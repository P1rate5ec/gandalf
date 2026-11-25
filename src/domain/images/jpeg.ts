import { tooLarge } from "./size.js";

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP1 = 0xe1;
const APP14 = 0xee;
const COM = 0xfe;
const EXIF = "Exif\0\0";

const isApp = (marker: number) => marker >= 0xe0 && marker <= 0xef;
/** Start of frame, whatever the coding; C4, C8 and CC are tables. */
const isFrame = (marker: number) =>
	marker >= 0xc0 &&
	marker <= 0xcf &&
	marker !== 0xc4 &&
	marker !== 0xc8 &&
	marker !== 0xcc;

/** The orientation an EXIF block states, 1 to 8; 1 when it states none that can be read. */
function orientationOf(body: Buffer): number {
	if (body.toString("latin1", 0, 6) !== EXIF) return 1;
	const tiff = body.subarray(6);
	if (tiff.length < 14) return 1;
	const order = tiff.toString("latin1", 0, 2);
	if (order !== "MM" && order !== "II") return 1;
	const u16 = (at: number) =>
		order === "MM" ? tiff.readUInt16BE(at) : tiff.readUInt16LE(at);
	const ifd = order === "MM" ? tiff.readUInt32BE(4) : tiff.readUInt32LE(4);
	if (ifd + 2 > tiff.length) return 1;
	const count = u16(ifd);
	for (let i = 0; i < count; i++) {
		const at = ifd + 2 + i * 12;
		if (at + 12 > tiff.length) return 1;
		if (u16(at) !== 0x0112) continue;
		const value = u16(at + 8);
		return value >= 1 && value <= 8 ? value : 1;
	}
	return 1;
}

/** An EXIF block that states the orientation and nothing else. */
function exifOf(orientation: number): Buffer {
	const tiff = Buffer.alloc(26);
	tiff.write("MM", 0, "latin1");
	tiff.writeUInt16BE(42, 2);
	tiff.writeUInt32BE(8, 4);
	tiff.writeUInt16BE(1, 8);
	tiff.writeUInt16BE(0x0112, 10);
	tiff.writeUInt16BE(3, 12);
	tiff.writeUInt32BE(1, 14);
	tiff.writeUInt16BE(orientation, 18);
	return segment(APP1, Buffer.concat([Buffer.from(EXIF, "latin1"), tiff]));
}

function segment(marker: number, body: Buffer): Buffer {
	const head = Buffer.from([0xff, marker, 0, 0]);
	head.writeUInt16BE(body.length + 2, 2);
	return Buffer.concat([head, body]);
}

/** The end of the coded data that starts at `at`: the next marker that is not part of it. */
function endOfScan(file: Buffer, from: number): number {
	let at = from;
	while (at + 1 < file.length) {
		if (file[at] !== 0xff) {
			at++;
			continue;
		}
		const next = file[at + 1] as number;
		if (next === 0xff) at++;
		else if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at += 2;
		else return at;
	}
	return -1;
}

export function cleanJpeg(file: Buffer): Buffer | null {
	const kept: Buffer[] = [];
	let orientation = 1;
	let hasFrame = false;
	let hasScan = false;
	let at = 2;
	while (at + 4 <= file.length || at + 2 === file.length) {
		if (file[at] !== 0xff) return null;
		const marker = file[at + 1] as number;
		if (marker === 0xff) {
			at++;
			continue;
		}
		if (marker === EOI) {
			if (!hasFrame || !hasScan) return null;
			return Buffer.concat([
				Buffer.from([0xff, SOI]),
				...(orientation === 1 ? [] : [exifOf(orientation)]),
				...kept,
				Buffer.from([0xff, EOI]),
			]);
		}
		if (marker < 0xc0 || (marker >= 0xd0 && marker <= SOI)) return null;
		if (at + 4 > file.length) return null;
		const length = file.readUInt16BE(at + 2);
		const end = at + 2 + length;
		if (length < 2 || end > file.length) return null;
		const body = file.subarray(at + 4, end);
		if (isFrame(marker)) {
			if (
				body.length < 6 ||
				tooLarge(body.readUInt16BE(3), body.readUInt16BE(1))
			)
				return null;
			hasFrame = true;
		}
		if (marker === APP1 && orientation === 1) orientation = orientationOf(body);
		/* Adobe's colour marker: without it some files show in the wrong colours. */
		const isAdobe =
			marker === APP14 &&
			body.length === 12 &&
			body.toString("latin1", 0, 5) === "Adobe";
		if ((!isApp(marker) || isAdobe) && marker !== COM)
			kept.push(segment(marker, body));
		at = end;
		if (marker === SOS) {
			const stop = endOfScan(file, at);
			if (stop < 0) return null;
			kept.push(file.subarray(at, stop));
			hasScan = true;
			at = stop;
		}
	}
	return null;
}
