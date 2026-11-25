/** What a photo's own bytes say it is. A file name or a browser's claim is never believed. */

export const PHOTO_MEDIA = Object.freeze({
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
} as const);
export type PhotoMediaType = keyof typeof PHOTO_MEDIA;

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const at = (bytes: Uint8Array, offset: number, text: string) =>
	[...text].every((c, i) => bytes[offset + i] === c.charCodeAt(0));

export function photoMediaType(bytes: Uint8Array): PhotoMediaType | undefined {
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
		return "image/jpeg";
	if (PNG.every((b, i) => bytes[i] === b) && at(bytes, 12, "IHDR"))
		return "image/png";
	if (at(bytes, 0, "RIFF") && at(bytes, 8, "WEBP") && at(bytes, 12, "VP8"))
		return "image/webp";
	return undefined;
}
