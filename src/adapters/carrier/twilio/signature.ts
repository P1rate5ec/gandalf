import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FormParams } from "../port.js";

/*
 * X-Twilio-Signature. The rule, read on https://www.twilio.com/docs/usage/security on
 * 2026-11-24: the full URL Twilio was given (scheme, host, port, query), then every POST
 * parameter sorted by name (case sensitive), name and value appended with no delimiter, HMAC-SHA1
 * keyed with the account's auth token, Base64. Repeated names (not stated on that page): their
 * distinct values, sorted, each with the name, as Twilio's own library does
 * (github.com/twilio/twilio-node, src/webhooks/webhooks.ts).
 *
 * The signature carries no time and no nonce: it proves who sent a request, not that it is new.
 * What is new is decided by the server (call and message ids, the one-time socket ticket).
 *
 * The URL is always built from the configured public address, never from a request header.
 */

const digest = (text: string): Buffer =>
	createHash("sha256").update(text, "utf8").digest();

/** Constant time whatever the lengths: both sides are hashed first. */
function same(given: string, expected: string): boolean {
	return timingSafeEqual(digest(given), digest(expected));
}

export function signatureOf(
	authToken: string,
	url: string,
	params: FormParams,
): string {
	let data = url;
	for (const name of [...params.keys()].sort())
		for (const value of [...new Set(params.get(name) ?? [])].sort())
			data += name + value;
	return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

/** The URL with the port its scheme implies: Twilio may sign either form. */
function forms(url: string): string[] {
	const match = /^(https|wss):\/\/([^/?#:]+)(:\d+)?([/?#].*|)$/.exec(url);
	if (match === null) return [url];
	const [, scheme, host, port, rest] = match;
	if (port !== undefined && port !== ":443") return [url];
	return [`${scheme}://${host}${rest}`, `${scheme}://${host}:443${rest}`];
}

function anyMatches(
	authToken: string,
	urls: readonly string[],
	params: FormParams,
	signature: string | undefined,
): boolean {
	if (authToken === "" || signature === undefined || signature === "")
		return false;
	let found = false;
	// Every form is compared, whichever matches.
	for (const url of urls)
		if (same(signature, signatureOf(authToken, url, params))) found = true;
	return found;
}

export function verifyFormSignature(input: {
	authToken: string;
	url: string;
	params: FormParams;
	signature: string | undefined;
}): boolean {
	return anyMatches(
		input.authToken,
		forms(input.url),
		input.params,
		input.signature,
	);
}

const NO_PARAMS: FormParams = new Map();

/**
 * The WebSocket upgrade. ConversationRelay signs its handshake
 * (https://www.twilio.com/docs/voice/conversationrelay/onboarding); the security page adds that a
 * trailing slash may be part of the signed URL. That the signed scheme is wss is not on Twilio's
 * pages; it was measured by others (dev.classmethod.jp, "Twilio ConversationRelay WebSocket
 * signature verification"), so it is checked first on the first real call (docs/runbooks/carrier.md).
 */
export function verifyUpgradeSignature(input: {
	authToken: string;
	socket_url: string;
	signature: string | undefined;
}): boolean {
	const base = forms(input.socket_url);
	return anyMatches(
		input.authToken,
		[...base, ...base.map((url) => `${url}/`)],
		NO_PARAMS,
		input.signature,
	);
}
