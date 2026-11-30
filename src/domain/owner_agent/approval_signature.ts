import {
	createHash,
	createPublicKey,
	type KeyObject,
	verify,
} from "node:crypto";
import { canonicalJson } from "./canonical.js";

/*
 * The bytes the owner's paired phone signs to approve, and their check (D-143, plan 2026-11-30
 * Task 6). The phone signs the UTF-8 of canonicalJson(request) + "\napprove" with its Secure
 * Enclave P-256 key: ECDSA over SHA-256, DER signature. The server builds `request` from the
 * stored approval row, never from what the phone sends. node:crypto only; nothing here throws.
 */

/** What the phone is shown and signs: exactly these eight fields. */
export interface SignedRequest {
	readonly v: 1;
	readonly approval_id: string;
	readonly payload_sha256: string;
	readonly summary: string;
	readonly tier: number;
	readonly nonce: string;
	readonly expires_at: string;
	readonly device_id: string;
}

const APPROVE = "\napprove";
/** An uncompressed X9.63 P-256 point: 0x04, then 32 bytes of x and 32 of y. */
const POINT_BYTES = 65;

/**
 * canonicalJson of exactly the eight fields: the `request` string the phone is sent (ruling R7)
 * and signs verbatim, followed by "\napprove".
 */
export function signedText(req: SignedRequest): string {
	return canonicalJson({
		v: req.v,
		approval_id: req.approval_id,
		payload_sha256: req.payload_sha256,
		summary: req.summary,
		tier: req.tier,
		nonce: req.nonce,
		expires_at: req.expires_at,
		device_id: req.device_id,
	});
}

/** signedText, a newline and `approve`, as UTF-8. */
export function signedBytes(req: SignedRequest): Buffer {
	return Buffer.from(`${signedText(req)}${APPROVE}`, "utf8");
}

/** Hex of the first 8 bytes of SHA-256 of the 65-byte point. */
export function keyIdOf(pub: Uint8Array): string {
	return createHash("sha256")
		.update(pub)
		.digest()
		.subarray(0, 8)
		.toString("hex");
}

/**
 * The key of a 65-byte uncompressed P-256 point, or undefined for anything else: another
 * length, a compressed point, or a point that is not on the curve (OpenSSL refuses it).
 */
export function p256PublicKey(pub: Uint8Array): KeyObject | undefined {
	if (!(pub instanceof Uint8Array) || pub.length !== POINT_BYTES)
		return undefined;
	if (pub[0] !== 0x04) return undefined;
	const raw = Buffer.from(pub);
	try {
		return createPublicKey({
			key: {
				kty: "EC",
				crv: "P-256",
				x: raw.subarray(1, 33).toString("base64url"),
				y: raw.subarray(33, 65).toString("base64url"),
			},
			format: "jwk",
		});
	} catch {
		return undefined;
	}
}

/**
 * True only for a DER ECDSA P-256 / SHA-256 signature by `pub` over signedBytes(req). A
 * malformed key, request or signature is false, never an exception.
 */
export function verifyApproval(
	pub: Uint8Array,
	req: SignedRequest,
	signatureDer: Uint8Array,
): boolean {
	try {
		const key = p256PublicKey(pub);
		if (key === undefined) return false;
		if (!(signatureDer instanceof Uint8Array) || signatureDer.length === 0)
			return false;
		return verify(
			"sha256",
			signedBytes(req),
			{ key, dsaEncoding: "der" },
			signatureDer,
		);
	} catch {
		return false;
	}
}
