/** What a photo is, from its first bytes. A name or a declared type is never believed. */

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const MAX_PHOTOS_PER_ITEM = 10;
export const PHOTO_EXTENSION: Readonly<Record<PhotoType, string>> = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
};
/** The only shape a stored photo's name has: random, from code. */
export const STORED_PHOTO_NAME = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;

const MIN_BYTES = 24;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const ascii = (bytes: Uint8Array, from: number, to: number): string =>
	String.fromCharCode(...bytes.subarray(from, to));

export function sniffImage(bytes: Uint8Array): PhotoType | undefined {
	if (bytes.length < MIN_BYTES) return undefined;
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
		return "image/jpeg";
	if (
		PNG_SIGNATURE.every((b, i) => bytes[i] === b) &&
		ascii(bytes, 12, 16) === "IHDR"
	)
		return "image/png";
	if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP")
		return "image/webp";
	return undefined;
}
