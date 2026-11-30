// FROZEN (plan 2026-11-30 owner phone app, Task 6; RED written by the test author). Implementers
// may not edit this file. The signed bytes of a tier-2 approval and their check (D-143): the phone
// signs canonicalJson(request) + "\napprove" (UTF-8) with a P-256 key, ECDSA over SHA-256, DER.
// Pure: src/domain/owner_agent/approval_signature.ts, node:crypto only. The fixed vector in
// tests/fixtures/phone/approval_vector.json is shared with the iOS tests (Task 9).
import {
	createHash,
	generateKeyPairSync,
	type KeyObject,
	sign,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
	type SignedRequest,
	signedBytes,
	verifyApproval,
} from "../../../src/domain/owner_agent/approval_signature.js";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";

const VECTOR = JSON.parse(
	readFileSync(
		join(import.meta.dirname, "../../fixtures/phone/approval_vector.json"),
		"utf8",
	),
) as {
	pub_x963_base64: string;
	pub_x963_hex: string;
	key_id: string;
	payload_text: string;
	request: SignedRequest;
	signed_text: string;
	signed_bytes_hex: string;
	signature_der_base64: string;
};

/** A P-256 key as the phone has it: the 65-byte X9.63 public point, and a signer. */
function phone(): { pub: Buffer; private: KeyObject } {
	const { publicKey, privateKey } = generateKeyPairSync("ec", {
		namedCurve: "P-256",
	});
	const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
	return {
		pub: Buffer.concat([
			Buffer.from([4]),
			Buffer.from(jwk.x, "base64url"),
			Buffer.from(jwk.y, "base64url"),
		]),
		private: privateKey,
	};
}
const signDer = (key: KeyObject, bytes: Buffer) =>
	sign("sha256", bytes, { key, dsaEncoding: "der" });
const signRaw = (key: KeyObject, bytes: Buffer) =>
	sign("sha256", bytes, { key, dsaEncoding: "ieee-p1363" });

const REQ: SignedRequest = {
	v: 1,
	approval_id: "00000000-0000-4000-8000-00000000a001",
	payload_sha256: createHash("sha256")
		.update('{"amount_minor":50000,"currency":"CAD"}', "utf8")
		.digest("hex"),
	summary: "Refund $500.00 CAD to Pat Example",
	tier: 2,
	nonce: "0123456789abcdef0123456789abcdef",
	expires_at: "2030-01-07T15:02:00.000Z",
	device_id: "00000000-0000-4000-8000-0000000000d1",
};

describe("the signed bytes", () => {
	test("are canonicalJson of the eight fields, a newline and `approve`, in UTF-8", () => {
		const bytes = signedBytes(REQ);
		expect(Buffer.isBuffer(bytes)).toBe(true);
		expect(bytes.toString("utf8")).toBe(`${canonicalJson(REQ)}\napprove`);
		expect(bytes.toString("utf8")).toMatch(
			/^\{"approval_id":".*","device_id":".*","expires_at":".*","nonce":".*","payload_sha256":".*","summary":".*","tier":2,"v":1\}\napprove$/,
		);
	});

	test("match the shared vector byte for byte (the iOS app signs these same bytes)", () => {
		const bytes = signedBytes(VECTOR.request);
		expect(bytes.toString("hex")).toBe(VECTOR.signed_bytes_hex);
		expect(bytes.toString("utf8")).toBe(VECTOR.signed_text);
		// Non-ASCII and a slash stay as they are; a quote is escaped once.
		expect(VECTOR.signed_text).toContain("—");
		expect(VECTOR.signed_text).toContain("INV-104/2");
		expect(VECTOR.signed_text).toContain('\\"kitchen\\"');
	});

	test("the vector's key_id is the first 8 bytes of SHA-256 of its 65-byte point, as hex", () => {
		const pub = Buffer.from(VECTOR.pub_x963_base64, "base64");
		expect(pub).toHaveLength(65);
		expect(pub[0]).toBe(4);
		expect(pub.toString("hex")).toBe(VECTOR.pub_x963_hex);
		expect(
			createHash("sha256").update(pub).digest().subarray(0, 8).toString("hex"),
		).toBe(VECTOR.key_id);
		expect(
			createHash("sha256").update(VECTOR.payload_text, "utf8").digest("hex"),
		).toBe(VECTOR.request.payload_sha256);
	});
});

describe("verifyApproval", () => {
	test("accepts the shared vector's DER signature", () => {
		expect(
			verifyApproval(
				Buffer.from(VECTOR.pub_x963_base64, "base64"),
				VECTOR.request,
				Buffer.from(VECTOR.signature_der_base64, "base64"),
			),
		).toBe(true);
	});

	test("accepts a signature over signedBytes(req) by the registered key", () => {
		const p = phone();
		expect(
			verifyApproval(p.pub, REQ, signDer(p.private, signedBytes(REQ))),
		).toBe(true);
	});

	test("refuses when any signed field differs from what was signed", () => {
		const p = phone();
		const sig = signDer(p.private, signedBytes(REQ));
		const changed: Partial<SignedRequest>[] = [
			{ summary: "Refund $5000.00 CAD to Pat Example" },
			{ summary: `${REQ.summary} ` },
			{
				payload_sha256: `${REQ.payload_sha256.slice(0, -1)}${REQ.payload_sha256.endsWith("0") ? "1" : "0"}`,
			},
			{ tier: 1 },
			{ expires_at: "2030-01-07T15:02:00.001Z" },
			{ expires_at: "2031-01-07T15:02:00.000Z" },
			{ nonce: "0123456789abcdef0123456789abcdee" },
			{ approval_id: "00000000-0000-4000-8000-00000000a002" },
			{ device_id: "00000000-0000-4000-8000-0000000000d2" },
		];
		for (const change of changed)
			expect(
				verifyApproval(p.pub, { ...REQ, ...change }, sig),
				JSON.stringify(change),
			).toBe(false);
	});

	test("a signature for approval A does not approve approval B", () => {
		const p = phone();
		const a = REQ;
		const b: SignedRequest = {
			...REQ,
			approval_id: "00000000-0000-4000-8000-00000000a0b0",
			nonce: "fedcba9876543210fedcba9876543210",
		};
		const sigA = signDer(p.private, signedBytes(a));
		expect(verifyApproval(p.pub, a, sigA)).toBe(true);
		expect(verifyApproval(p.pub, b, sigA)).toBe(false);
	});

	test("refuses a signature over other words: the bare request, a decline, or the request with a different ending", () => {
		const p = phone();
		const json = canonicalJson(REQ);
		for (const text of [
			json,
			`${json}\ndecline`,
			`${json}\napprove\n`,
			`${json} \napprove`,
			`${JSON.stringify(REQ)}\napprove`,
		])
			expect(
				verifyApproval(
					p.pub,
					REQ,
					signDer(p.private, Buffer.from(text, "utf8")),
				),
				JSON.stringify(text.slice(-12)),
			).toBe(false);
	});

	test("refuses another key's signature", () => {
		const p = phone();
		const other = phone();
		expect(
			verifyApproval(p.pub, REQ, signDer(other.private, signedBytes(REQ))),
		).toBe(false);
	});

	test("takes DER only: a raw r||s signature is refused, without throwing", () => {
		const p = phone();
		expect(
			verifyApproval(p.pub, REQ, signRaw(p.private, signedBytes(REQ))),
		).toBe(false);
	});

	test("malformed keys and signatures are refused, never thrown", () => {
		const p = phone();
		const sig = signDer(p.private, signedBytes(REQ));
		const offCurve = Buffer.alloc(65, 7);
		offCurve[0] = 4;
		const compressed = Buffer.from(p.pub);
		compressed[0] = 2;
		for (const pub of [
			Buffer.alloc(0),
			p.pub.subarray(0, 64),
			Buffer.concat([p.pub, Buffer.from([0])]),
			compressed,
			offCurve,
		])
			expect(() => verifyApproval(pub, REQ, sig)).not.toThrow();
		for (const pub of [
			Buffer.alloc(0),
			p.pub.subarray(0, 64),
			compressed,
			offCurve,
		])
			expect(verifyApproval(pub, REQ, sig)).toBe(false);
		for (const bad of [
			Buffer.alloc(0),
			Buffer.from([0x30, 0x00]),
			Buffer.alloc(72, 0xff),
			sig.subarray(0, sig.length - 1),
		]) {
			expect(() => verifyApproval(p.pub, REQ, bad)).not.toThrow();
			expect(verifyApproval(p.pub, REQ, bad)).toBe(false);
		}
	});
});
