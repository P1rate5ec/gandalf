/*
 * The addresses a website import may read (D-164). Pure: no lookup happens here, so a name that
 * passes is still checked against the addresses it resolves to, at every hop, by the fetcher
 * (src/adapters/website/). An owner's website is a public name over https on the standard port;
 * anything else (a login in the address, another port, a bare IP, a name only a local network
 * knows) is refused before any connection.
 */

export type AddressRefusal =
	| "not_an_address"
	| "not_https"
	| "has_login"
	| "bad_port"
	| "bad_host";

export type StartAddress =
	| { readonly ok: true; readonly url: URL }
	| { readonly ok: false; readonly code: AddressRefusal };

/** The longest address kept or shown. */
export const MAX_ADDRESS = 300;

/** Names that only a local network, a machine or a private zone answers to. */
const LOCAL_SUFFIXES = [
	"localhost",
	"local",
	"internal",
	"intranet",
	"lan",
	"home",
	"corp",
	"home.arpa",
	"localdomain",
	"test",
	"invalid",
	"example",
	"onion",
] as const;

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** A public DNS name: two labels or more, letters, digits and hyphens, no local suffix. */
export function publicHostName(host: string): boolean {
	const name = host.toLowerCase().replace(/\.$/, "");
	if (name.length === 0 || name.length > 253) return false;
	const labels = name.split(".");
	if (labels.length < 2 || !labels.every((label) => LABEL.test(label)))
		return false;
	// The top label is never all digits: that is an IP address written as a name.
	if (/^\d+$/.test(labels[labels.length - 1] ?? "")) return false;
	return !LOCAL_SUFFIXES.some(
		(suffix) => name === suffix || name.endsWith(`.${suffix}`),
	);
}

function checked(url: URL): StartAddress {
	if (url.protocol !== "https:") return { ok: false, code: "not_https" };
	if (url.username !== "" || url.password !== "")
		return { ok: false, code: "has_login" };
	if (url.port !== "") return { ok: false, code: "bad_port" };
	if (!publicHostName(url.hostname)) return { ok: false, code: "bad_host" };
	if (url.href.length > MAX_ADDRESS)
		return { ok: false, code: "not_an_address" };
	url.hash = "";
	return { ok: true, url };
}

/**
 * The owner's typed address as the first page to read. A missing scheme is https; a typed
 * http:// is read as https:// (the owner named the site; a redirect to http is still refused).
 */
export function startAddress(words: string): StartAddress {
	const text = words.trim();
	if (text === "" || text.length > MAX_ADDRESS || /\s/.test(text))
		return { ok: false, code: "not_an_address" };
	const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text)
		? text.replace(/^http:\/\//i, "https://")
		: `https://${text}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		return { ok: false, code: "not_an_address" };
	}
	return checked(url);
}

/** A redirect's target, or a link: the same rules as the start, resolved against `base`. */
export function nextAddress(href: string, base: URL): StartAddress {
	let url: URL;
	try {
		url = new URL(href, base);
	} catch {
		return { ok: false, code: "not_an_address" };
	}
	return checked(url);
}

/** The site without a leading "www.": example.com and www.example.com are one site. */
export const siteOf = (url: URL): string =>
	url.hostname
		.toLowerCase()
		.replace(/\.$/, "")
		.replace(/^www\./, "");

export const sameSite = (a: URL, b: URL): boolean => siteOf(a) === siteOf(b);

/** Files that are never a page of words. */
const NOT_A_PAGE =
	/\.(?:pdf|jpe?g|png|gif|webp|svg|ico|bmp|tiff?|mp[34]|mov|avi|webm|zip|gz|tgz|rar|7z|docx?|xlsx?|pptx?|css|js|json|xml|rss|woff2?|ttf|eot|exe|dmg|apk)$/i;

/** A link to follow: same site, https, a page (not a file), no fragment. */
export function linkToFollow(href: string, base: URL, start: URL): URL | null {
	const raw = href.trim();
	if (raw === "" || /^(?:mailto|tel|javascript|data|sms|ftp):/i.test(raw))
		return null;
	const next = nextAddress(raw, base);
	if (!next.ok || !sameSite(next.url, start)) return null;
	if (NOT_A_PAGE.test(next.url.pathname)) return null;
	return next.url;
}

/** Words that make a page more likely to hold the facts a receptionist needs. */
const USEFUL =
	/about|service|contact|hour|area|location|faq|question|warrant|guarantee|polic|return|refund|payment|pay|estimate|quote|deliver|emergenc|team|company|what-we-do/i;

/** How useful a link looks (higher first); 0 for one that says nothing. */
export function linkScore(url: URL, text: string): number {
	const words = `${url.pathname} ${text}`;
	const hits = words.match(new RegExp(USEFUL.source, "gi"))?.length ?? 0;
	const depth = url.pathname.split("/").filter((part) => part !== "").length;
	return hits * 10 - depth - (url.search === "" ? 0 : 5);
}
