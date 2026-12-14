import { createHmac, timingSafeEqual } from "node:crypto";
import type { BusinessConfig } from "../../config/business.js";
import { isUuid } from "../deps.js";

/*
 * Booking links: the address of the booking page with a token that nobody can make or guess, and
 * that stops working by itself. A token says which record it was written for and until when, under
 * a keyed hash. It is made from the record alone (no clock, no randomness), so a follow-up that is
 * planned again carries the same text. It opens the booking page and nothing else: no name, no
 * record and no visit is shown to whoever holds it.
 */

export const LINK_KINDS = ["call", "inquiry"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export interface BookingLinks {
	/** The link written for this record, good for the configured days after `from`. */
	linkFor(kind: LinkKind, source_id: string, from: Date): string | undefined;
	/** What a token was written for; undefined when it is not ours, changed or too old. */
	read(
		token: string,
		now: Date,
	): { kind: LinkKind; source_id: string } | undefined;
}

const PREFIX: Readonly<Record<LinkKind, string>> = {
	call: "c1",
	inquiry: "i1",
};
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const MAC_BYTES = 16;
const BODY_BYTES = 20;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** 36 bytes in base32: 58 characters, the last of them holding 2 unused bits. */
const TOKEN = /^(c1|i1)([a-z2-7]{58})$/;

/** Lower-case base32 without padding; also the estimate links' spelling (D-166). */
export function encode(bytes: Buffer): string {
	let out = "";
	let held = 0;
	let bits = 0;
	for (const byte of bytes) {
		held = (held << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			out += ALPHABET[(held >> bits) & 31];
		}
		held &= (1 << bits) - 1;
	}
	return bits === 0 ? out : out + ALPHABET[(held << (5 - bits)) & 31];
}

export function decode(text: string): Buffer {
	const out: number[] = [];
	let held = 0;
	let bits = 0;
	for (const char of text) {
		held = (held << 5) | ALPHABET.indexOf(char);
		bits += 5;
		if (bits >= 8) {
			bits -= 8;
			out.push((held >> bits) & 255);
			held &= (1 << bits) - 1;
		}
	}
	return Buffer.from(out);
}

export const uuidBytes = (id: string) =>
	Buffer.from(id.replaceAll("-", ""), "hex");
export function uuidText(bytes: Buffer): string {
	const hex = bytes.toString("hex");
	return [
		hex.slice(0, 8),
		hex.slice(8, 12),
		hex.slice(12, 16),
		hex.slice(16, 20),
		hex.slice(20),
	].join("-");
}

/** Undefined when the site has no address or no key: then no link is written or accepted. */
export function createBookingLinks(
	config: BusinessConfig,
	secret: string | undefined,
): BookingLinks | undefined {
	const { address, booking_link_days } = config.website;
	if (address === undefined || secret === undefined) return undefined;
	const mac = (kind: LinkKind, body: Buffer) =>
		createHmac("sha256", secret)
			.update(`booking link ${PREFIX[kind]} `)
			.update(body)
			.digest()
			.subarray(0, MAC_BYTES);
	return {
		linkFor(kind, source_id, from) {
			if (!isUuid(source_id)) return undefined;
			const until = from.getTime() + booking_link_days * DAY_MS;
			const body = Buffer.alloc(BODY_BYTES);
			uuidBytes(source_id).copy(body, 0);
			body.writeUInt32BE(Math.floor(until / MINUTE_MS), 16);
			const token = encode(Buffer.concat([body, mac(kind, body)]));
			return `${address}/b/${PREFIX[kind]}${token}`;
		},
		read(token, now) {
			const m = TOKEN.exec(token);
			const kind = LINK_KINDS.find((k) => PREFIX[k] === m?.[1]);
			if (kind === undefined || m?.[2] === undefined) return undefined;
			const bytes = decode(m[2]);
			// One spelling per token.
			if (encode(bytes) !== m[2]) return undefined;
			const body = bytes.subarray(0, BODY_BYTES);
			if (!timingSafeEqual(bytes.subarray(BODY_BYTES), mac(kind, body)))
				return undefined;
			if (now.getTime() > body.readUInt32BE(16) * MINUTE_MS) return undefined;
			return { kind, source_id: uuidText(body.subarray(0, 16)) };
		},
	};
}
