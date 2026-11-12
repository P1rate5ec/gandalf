import { createHash, timingSafeEqual } from "node:crypto";

const digest = (text: string): Buffer =>
	createHash("sha256").update(text, "utf8").digest();

/** Constant-time comparison: both sides are hashed first, so lengths never leak. */
export function sameSecret(given: string, expected: string): boolean {
	return timingSafeEqual(digest(given), digest(expected));
}

/** The token of an `Authorization: Bearer <token>` header, or undefined. */
export function parseBearer(header: string | undefined): string | undefined {
	if (header === undefined) return undefined;
	const match = /^Bearer ([^\s]+)$/.exec(header);
	return match?.[1];
}
