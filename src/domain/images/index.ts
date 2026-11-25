import { err, ok, type Result } from "../shared/result.js";
import { cleanJpeg } from "./jpeg.js";
import { cleanPng } from "./png.js";
import { cleanWebp } from "./webp.js";

/*
 * Photos sent through the website. What a file is comes from its bytes, never from its name or
 * its stated type. Cleaning copies the parts that hold the picture and leaves out the rest
 * (EXIF with its place and time, XMP, comments, thumbnails, colour profiles, anything after the
 * end), so a part nobody thought of is dropped too. A file it cannot read through is refused.
 */

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export type ImageError = "not_an_image" | "damaged";

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function sniffImage(file: Buffer): ImageType | null {
	if (file.length < 16) return null;
	if (file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff)
		return "image/jpeg";
	if (file.subarray(0, 8).equals(PNG_HEAD)) return "image/png";
	if (
		file.toString("latin1", 0, 4) === "RIFF" &&
		file.toString("latin1", 8, 12) === "WEBP"
	)
		return "image/webp";
	return null;
}

const CLEANERS = {
	"image/jpeg": cleanJpeg,
	"image/png": cleanPng,
	"image/webp": cleanWebp,
} as const;

export function cleanImage(
	file: Buffer,
): Result<{ media_type: ImageType; data: Buffer }, ImageError> {
	const media_type = sniffImage(file);
	if (media_type === null) return err("not_an_image");
	const data = CLEANERS[media_type](file);
	return data === null ? err("damaged") : ok({ media_type, data });
}
