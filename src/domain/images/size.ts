const MAX_SIDE = 16_384;
const MAX_PIXELS = 120_000_000;

/** A picture no phone takes, and a browser may fall over showing. */
export function tooLarge(width: number, height: number): boolean {
	return (
		width < 1 ||
		height < 1 ||
		width > MAX_SIDE ||
		height > MAX_SIDE ||
		width * height > MAX_PIXELS
	);
}
