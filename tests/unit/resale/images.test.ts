import { expect, test } from "vitest";
import {
	MAX_PHOTO_BYTES,
	sniffImage,
} from "../../../src/domain/resale/images.js";
import { JPEG, PNG, WEBP } from "../../support/photos.js";

test("the type of a photo is what its first bytes say, never its name", () => {
	expect(sniffImage(JPEG)).toBe("image/jpeg");
	expect(sniffImage(PNG)).toBe("image/png");
	expect(sniffImage(WEBP)).toBe("image/webp");
	for (const bad of [
		Buffer.alloc(0),
		Buffer.from("GIF89a......................."),
		Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"),
		Buffer.from("%PDF-1.7 aaaaaaaaaaaaaaaaaaaaa"),
		Buffer.from("RIFF\0\0\0\0WAVEfmt aaaaaaaaaaaa"),
		JPEG.subarray(0, 4),
		PNG.subarray(0, 10),
	])
		expect(sniffImage(bad)).toBeUndefined();
	expect(MAX_PHOTO_BYTES).toBeLessThanOrEqual(10 * 1024 * 1024);
});
