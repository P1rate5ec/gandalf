/**
 * Which web addresses the owner agent's browser may open (each one still needs approval).
 * Never this machine, its network, a file, or a browser page: the inspection UI listens on
 * the loopback address. A public name that resolves to a private address is not seen here.
 */

function isPrivateIpv4(host: string): boolean {
	const parts = host.split(".").map(Number);
	const [a = -1, b = -1] = parts;
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		a >= 224 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && (b === 168 || b === 0)) ||
		(a === 198 && (b === 18 || b === 19))
	);
}

/** A URL host name (an IPv6 one in brackets). Unknown shapes are private (fail closed). */
export function isPrivateHost(rawHost: string): boolean {
	const host = rawHost.toLowerCase().replace(/\.$/, "");
	if (host.startsWith("[")) {
		// Only global unicast addresses (2000::/3) are public; a mapped or local one is not.
		return !/^\[[23][0-9a-f]{3}:/.test(host);
	}
	if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return isPrivateIpv4(host);
	if (!host.includes(".")) return true;
	if (/\.(localhost|local|internal|lan|home|corp|intranet|arpa)$/.test(host))
		return true;
	return !/^[a-z0-9.-]+$/.test(host);
}

export type UrlCheck =
	| { readonly ok: true; readonly url: string }
	| {
			readonly ok: false;
			readonly code:
				| "bad_url"
				| "scheme"
				| "private_host"
				| "credentials"
				| "port";
	  };

export function checkWebUrl(raw: string): UrlCheck {
	if (raw.length > 2048) return { ok: false, code: "bad_url" };
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return { ok: false, code: "bad_url" };
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		return { ok: false, code: "scheme" };
	if (url.username !== "" || url.password !== "")
		return { ok: false, code: "credentials" };
	if (!["", "80", "443", "8080", "8443"].includes(url.port))
		return { ok: false, code: "port" };
	if (isPrivateHost(url.hostname)) return { ok: false, code: "private_host" };
	return { ok: true, url: url.href };
}
