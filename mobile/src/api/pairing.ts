import { normalizeBaseUrl } from "./client";

/** What the pairing QR carries: `gandalf-pair:v1?url=<base url>&code=<code>` (contract v1). */
export type PairingInfo = { url: string; code: string };

const PREFIX = "gandalf-pair:v1?";

/** The code the computer prints: 8 characters. Spaces and dashes typed by hand are dropped. */
export function cleanCode(raw: string): string {
	return raw.replace(/[\s-]/g, "").toUpperCase();
}

export function isValidCode(code: string): boolean {
	return /^[A-Z0-9]{8}$/.test(code);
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
