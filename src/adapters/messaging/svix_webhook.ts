import { createHmac, timingSafeEqual } from "node:crypto";
import { field } from "./http_outcome.js";

/**
 * The email provider's delivery events, signed as Svix documents
 * (https://docs.svix.com/receiving/verifying-payloads/how-manual, read 2026-11-24): HMAC-SHA256
 * over `id.timestamp.body` with the base64 bytes behind `whsec_`; `svix-signature` holds
 * space-separated `v1,<base64>` entries. The body is the bytes received, the timestamp is
 * seconds, and one further from now than the tolerance is refused as a replay.
 */

const TOLERANCE_S = 300;
/** Event types that say what became of a message (the provider's `email.*` events). */
const STATUS: Readonly<Record<string, string>> = {
	"email.sent": "sent",
	"email.delivered": "delivered",
	"email.bounced": "undelivered",
	"email.failed": "failed",
	"email.complained": "complained",
};

export interface EmailEvent {
	readonly provider_message_id: string;
	readonly status: string;
}

function signedBy(key: Buffer, signed: string, header: string): boolean {
	const expected = createHmac("sha256", key).update(signed).digest();
	let found = false;
	for (const entry of header.split(" ").slice(0, 10)) {
		const [version, value, ...rest] = entry.split(",");
		if (version !== "v1" || value === undefined || rest.length > 0) continue;
		const given = Buffer.from(value, "base64");
		if (given.length === expected.length && timingSafeEqual(given, expected))
			found = true;
	}
	return found;
}

export function readEmailEvent(
	secret: string,
	now: () => Date,
	input: {
		readonly raw: string;
		readonly headers: Readonly<Record<string, string | undefined>>;
	},
): EmailEvent | "ignored" | undefined {
	const id = input.headers["svix-id"];
	const timestamp = input.headers["svix-timestamp"];
	const signature = input.headers["svix-signature"];
	if (id === undefined || timestamp === undefined || signature === undefined)
		return undefined;
	const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
	if (key.length < 8 || !/^\d{1,12}$/.test(timestamp)) return undefined;
	const age = Math.abs(now().getTime() / 1000 - Number(timestamp));
	if (age > TOLERANCE_S) return undefined;
	if (!signedBy(key, `${id}.${timestamp}.${input.raw}`, signature))
		return undefined;
	let body: unknown;
	try {
		body = JSON.parse(input.raw);
	} catch {
		return undefined;
	}
	const type = field(body, "type");
	const message = field(field(body, "data"), "email_id");
	const status = typeof type === "string" ? STATUS[type] : undefined;
	if (status === undefined || typeof message !== "string") return "ignored";
	return /^[A-Za-z0-9-]{2,64}$/.test(message)
		? { provider_message_id: message, status }
		: "ignored";
}
