import { normalizeBaseUrl } from "./client";

/**
 * What the pairing QR carries: `gandalf-pair:v1?url=<base url>&code=<code>` (contract v1). As built
 * (`src/cli/phone_devices.ts`), the url is percent-encoded and already ends in `/m/v1`; it is https,
 * or http only on the computer itself or a private network (127.*, 10.*, 192.168.*, 172.16-31.*,
 * 100.* for Tailscale).
 */
export type PairingInfo = { url: string; code: string };

const PREFIX = "gandalf-pair:v1?";

/**
 * The code alphabet of `pnpm phone:pair` (src/services/owner/phone_pairing.ts): capitals and digits
 * without the look-alikes I, O, 0 and 1. The computer prints it as `ABCD-EFGH`.
 */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;

/** The code the computer prints: 8 characters. Spaces and dashes typed by hand are dropped. */
export function cleanCode(raw: string): string {
	return raw.replace(/[\s-]/g, "").toUpperCase();
}

export function isValidCode(code: string): boolean {
	return code.length === CODE_LENGTH && [...code].every((ch) => CODE_ALPHABET.includes(ch));
}

/** Fails closed: anything that is not exactly our format is refused (returns null). */
export function parsePairingQr(data: string): PairingInfo | null {
	const text = data.trim();
	if (!text.startsWith(PREFIX)) return null;
	const query = text.slice(PREFIX.length);
	const values = new Map<string, string>();
	for (const part of query.split("&")) {
		const eq = part.indexOf("=");
		if (eq <= 0) return null;
		const key = part.slice(0, eq);
		let value: string;
		try {
			value = decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " "));
		} catch {
			return null;
		}
		if (values.has(key)) return null;
		values.set(key, value);
	}
	const url = values.get("url");
	const rawCode = values.get("code");
	if (!url || !rawCode) return null;
	if (!/^https?:\/\/[^\s/]+/i.test(url)) return null;
	const code = cleanCode(rawCode);
	if (!isValidCode(code)) return null;
	return { url: normalizeBaseUrl(url), code };
}
