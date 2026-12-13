import { createHmac, timingSafeEqual } from "node:crypto";
import type { BusinessConfig } from "../../config/business.js";
import { isUuid } from "../deps.js";
import {
	decode,
	encode,
	uuidBytes,
	uuidText,
} from "../website/booking_links.js";

/*
 * Estimate links (lane quotes, D-166, plan F-05). The address of one version of one estimate on the
 * public site, with a token nobody can make or guess and that stops working by itself. The token says
 * which estimate and which version it was written for, and until when, under a keyed hash (the same
 * SITE_LINK_SECRET as booking links, with its own label, so a booking token is never an estimate
 * token). It is made from the record alone (no clock, no randomness): the same version always carries
 * the same link. A new version needs a new link; the old one then says the estimate has changed.
 *
 * Neutral code: the website (public) reads tokens with it, the owner's side writes links with it.
 */

export interface EstimateLink {
	readonly estimate_id: string;
	readonly version: number;
}

export interface EstimateLinks {
	/** The link for this version, good until `until`; undefined if it cannot be written. */
	linkFor(
		estimate_id: string,
		version: number,
		until: Date,
	): string | undefined;
	/** What a token was written for; undefined when it is not ours, altered or too old. */
	read(token: string, now: Date): EstimateLink | undefined;
	/** A keyed hash of a visitor's address: the same address gives the same text, never the address. */
	hashAddress(address: string): string;
}

const PREFIX = "e1";
const MAC_BYTES = 16;
/** 16 bytes of id, 4 of version, 4 of minutes since 1970. */
const BODY_BYTES = 24;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** 40 bytes in base32: exactly 64 characters. */
const TOKEN = /^e1([a-z2-7]{64})$/;
const MAX_VERSION = 0xffff_ffff;

/** The last moment a version's link works: its days after the version was made, or its last day. */
export function linkUntil(
	config: BusinessConfig,
	version_made_at: Date,
	valid_until: Date | null,
): Date {
	const days = new Date(
		version_made_at.getTime() + config.website.estimate_link_days * DAY_MS,
	);
	return valid_until !== null && valid_until < days ? valid_until : days;
}

/** Undefined when the site has no address or no key: then no link is written or accepted. */
export function createEstimateLinks(
	config: BusinessConfig,
	secret: string | undefined,
): EstimateLinks | undefined {
	const { address } = config.website;
	if (address === undefined || secret === undefined || secret === "")
		return undefined;
	const mac = (body: Buffer) =>
		createHmac("sha256", secret)
			.update("estimate link e1 ")
			.update(body)
			.digest()
			.subarray(0, MAC_BYTES);
	return {
		linkFor(estimate_id, version, until) {
			if (
				!isUuid(estimate_id) ||
				!Number.isSafeInteger(version) ||
				version < 1 ||
				version > MAX_VERSION
			)
				return undefined;
			const minutes = Math.floor(until.getTime() / MINUTE_MS);
			if (
				!Number.isSafeInteger(minutes) ||
				minutes < 0 ||
				minutes > MAX_VERSION
			)
				return undefined;
			const body = Buffer.alloc(BODY_BYTES);
			uuidBytes(estimate_id).copy(body, 0);
			body.writeUInt32BE(version, 16);
			body.writeUInt32BE(minutes, 20);
			return `${address}/e/${PREFIX}${encode(Buffer.concat([body, mac(body)]))}`;
		},
		read(token, now) {
			const m = TOKEN.exec(token);
			if (m?.[1] === undefined) return undefined;
			const bytes = decode(m[1]);
			// One spelling per token.
			if (bytes.length !== BODY_BYTES + MAC_BYTES || encode(bytes) !== m[1])
				return undefined;
			const body = bytes.subarray(0, BODY_BYTES);
			if (!timingSafeEqual(bytes.subarray(BODY_BYTES), mac(body)))
				return undefined;
			if (now.getTime() > body.readUInt32BE(20) * MINUTE_MS) return undefined;
			const version = body.readUInt32BE(16);
			if (version < 1) return undefined;
			return { estimate_id: uuidText(body.subarray(0, 16)), version };
		},
		hashAddress(addressText) {
			return createHmac("sha256", secret)
				.update("estimate answer address ")
				.update(addressText)
				.digest("hex");
		},
	};
}

export { PREFIX as ESTIMATE_TOKEN_PREFIX };
