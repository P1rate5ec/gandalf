import { tooLarge } from "./size.js";

/** What draws the picture; text, EXIF, time, profiles, animation and unknown chunks are dropped. */
const KEPT = new Set(["IHDR", "PLTE", "tRNS", "gAMA", "cHRM", "sRGB", "IDAT"]);

export function cleanPng(file: Buffer): Buffer | null {
	const kept: Buffer[] = [file.subarray(0, 8)];
	let seen = { header: false, data: false };
	let at = 8;
	while (at + 12 <= file.length) {
		const length = file.readUInt32BE(at);
		const end = at + 12 + length;
		if (end > file.length) return null;
		const type = file.toString("latin1", at + 4, at + 8);
		if (!seen.header) {
			if (type !== "IHDR" || length !== 13) return null;
			if (tooLarge(file.readUInt32BE(at + 8), file.readUInt32BE(at + 12)))
				return null;
			seen = { ...seen, header: true };
		} else if (type === "IHDR") return null;
		if (type === "IDAT") seen = { ...seen, data: true };
		if (type === "IEND") {
			if (!seen.data) return null;
			kept.push(file.subarray(at, end));
			return Buffer.concat(kept);
		}
		if (KEPT.has(type)) kept.push(file.subarray(at, end));
		at = end;
	}
	return null;
}
