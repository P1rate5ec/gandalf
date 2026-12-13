import { createHash, timingSafeEqual } from "node:crypto";

/*
 * PKCE (RFC 7636) and the state value of one authorization (RFC 6749 section 10.12; RFC 8252 for
 * installed apps). The verifier is 32 random bytes as base64url (43 characters, inside RFC 7636's
 * 43 to 128), the challenge is S256 only (never "plain"), and the state is 32 more random bytes,
 * compared in constant time when the browser comes back.
 */

export type RandomBytes = (n: number) => Uint8Array;

const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

const base64url = (bytes: Uint8Array): string =>
	Buffer.from(bytes).toString("base64url");

function random32(random: RandomBytes): Uint8Array {
	const bytes = random(32);
	if (bytes.length !== 32) throw new Error("pkce: not enough random bytes");
	return bytes;
}

export interface PkcePair {
	readonly verifier: string;
	readonly challenge: string;
	readonly method: "S256";
}

export function makePkce(random: RandomBytes): PkcePair {
	const verifier = base64url(random32(random));
	return { verifier, challenge: challengeOf(verifier), method: "S256" };
}

/** BASE64URL(SHA256(ASCII(verifier))), RFC 7636 section 4.2. */
export function challengeOf(verifier: string): string {
	if (!VERIFIER.test(verifier)) throw new Error("pkce: not a verifier");
	return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function makeState(random: RandomBytes): string {
	return base64url(random32(random));
}

/** Constant time; false for anything that is not the same string. */
export function sameState(expected: string, given: unknown): boolean {
	if (typeof given !== "string") return false;
	const a = Buffer.from(expected, "utf8");
	const b = Buffer.from(given, "utf8");
	return a.length === b.length && timingSafeEqual(a, b);
}
