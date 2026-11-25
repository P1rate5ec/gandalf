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
