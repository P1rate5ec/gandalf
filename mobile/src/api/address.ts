// The one rule for where the phone may send its token (review m2, the same rule as the computer's
// `pairingUrl`, review m1): https to any host name; plain http only to the computer itself
// (exactly `localhost`) or an IPv4 literal in 127/8, 10/8, 172.16/12, 192.168/16 or Tailscale's
// 100.64/10. No user name or password in the address, no query, no fragment. Parsed by hand:
// React Native's URL does not implement `hostname`.

export type AddressCheck = { ok: true; url: string } | { ok: false; why: string };

const BASE_PATH = "/m/v1";

/** The four octets of a dotted IPv4 literal (no leading zeros, each 0-255), else null. */
export function ipv4Octets(host: string): [number, number, number, number] | null {
	const parts = host.split(".");
	if (parts.length !== 4) return null;
	const out: number[] = [];
	for (const p of parts) {
		if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
		const n = Number(p);
		if (n > 255) return null;
		out.push(n);
	}
	return out as [number, number, number, number];
}

/** True for a host plain http may go to: exactly `localhost`, or an IPv4 literal in a private range. */
export function isLocalHost(host: string): boolean {
	if (host.toLowerCase() === "localhost") return true;
	const o = ipv4Octets(host);
	if (!o) return false;
	const [a, b] = o;
	return (
		a === 127 ||
		a === 10 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 100 && b >= 64 && b <= 127)
	);
}

const NOT_ALLOWED = "That address can't be used. Use the address pnpm phone:pair shows: https://, or http:// only for this computer's own network address.";

/**
 * Checks and normalizes a computer's address (typed, or from the pairing QR) to `<scheme>://<host>[:port]<path>/m/v1`.
 * A typed address without a scheme gets `https://`.
 */
export function checkAddress(raw: string): AddressCheck {
	let text = raw.trim();
	if (!text) return { ok: false, why: "Type the computer's address, as shown by pnpm phone:pair." };
	if (/\s/.test(text)) return { ok: false, why: NOT_ALLOWED };
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
		// No scheme typed. Anything that still looks like `word:` (javascript:, mailto:) is refused.
		if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return { ok: false, why: NOT_ALLOWED };
		text = `https://${text}`;
	}
	const m = /^(https?):\/\/([^/?#]*)([^?#]*)$/i.exec(text);
	if (!m) return { ok: false, why: NOT_ALLOWED };
	const scheme = m[1]!.toLowerCase();
	const authority = m[2]!;
	let path = m[3]!;
	if (authority.includes("@")) return { ok: false, why: "That address holds a user name or password. Use the address pnpm phone:pair shows." };

	let host: string;
	let port = "";
	const v6 = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i.exec(authority);
	if (v6) {
		host = `[${v6[1]!.toLowerCase()}]`;
		port = v6[2] ?? "";
	} else {
		const hp = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(authority);
		if (!hp) return { ok: false, why: NOT_ALLOWED };
		host = hp[1]!.toLowerCase().replace(/\.$/, "");
		port = hp[2] ?? "";
		if (!host || host.startsWith(".") || host.includes("..") || host.startsWith("-")) return { ok: false, why: NOT_ALLOWED };
	}
	if (port && (Number(port) < 1 || Number(port) > 65535)) return { ok: false, why: NOT_ALLOWED };
	if (scheme === "http" && !isLocalHost(host)) {
		return { ok: false, why: "Plain http:// only works for this computer's own network address (like 192.168.1.20 or a Tailscale 100.x address). Use https:// for a name." };
	}

	path = path.replace(/\/+$/, "");
	if (!/^[A-Za-z0-9/_.~-]*$/.test(path) || path.split("/").some((seg) => seg === "." || seg === "..")) return { ok: false, why: NOT_ALLOWED };
	if (!path.endsWith(BASE_PATH)) path = `${path}${BASE_PATH}`;
	return { ok: true, url: `${scheme}://${host}${port ? `:${port}` : ""}${path}` };
}

/**
 * The origin of an absolute http(s) address as `scheme://host[:port]`: lower case, the scheme's
 * default port dropped. Null for anything else, an address with a user name included. Parsed by
 * hand like the rest of this file.
 */
export function originOf(url: string): string | null {
	const m = /^(https?):\/\/([^/?#]*)(?:[/?#]|$)/i.exec(url);
	if (!m) return null;
	const scheme = m[1]!.toLowerCase();
	const authority = m[2]!.toLowerCase();
	if (authority === "" || authority.includes("@")) return null;
	const hp = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/.exec(authority);
	if (!hp) return null;
	const port = hp[2];
	const fallback = scheme === "https" ? "443" : "80";
	return port === undefined || String(Number(port)) === fallback ? `${scheme}://${hp[1]}` : `${scheme}://${hp[1]}:${Number(port)}`;
}
