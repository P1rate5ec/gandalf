/*
 * Which write came from this server's own pages (FL-74). The browser sends the login by itself,
 * with another site's form too; what that site cannot change is the Origin the browser names.
 * A missing, repeated or unreadable Origin is a refusal, and so is a `null` one.
 */

/** The methods that change nothing and need no Origin: a link from a letter opens a page. */
export const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

type Header = string | string[] | undefined;

/** A URL that is an origin and nothing more; undefined for anything else. */
function bare(text: string): URL | undefined {
	if (!URL.canParse(text)) return undefined;
	const url = new URL(text);
	return url.href === `${url.origin}/` ? url : undefined;
}

export function fromOwnOrigin(headers: {
	origin?: Header;
	host?: string | undefined;
	"sec-fetch-site"?: Header;
}): boolean {
	const { origin, host, "sec-fetch-site": site } = headers;
	if (site !== undefined && site !== "same-origin") return false;
	if (typeof origin !== "string" || host === undefined || host === "")
		return false;
	const named = bare(origin);
	if (named === undefined || named.origin !== origin) return false;
	if (named.protocol !== "http:" && named.protocol !== "https:") return false;
	// Read under the same scheme, so that a default port, named or not, is the same place.
	return bare(`${named.protocol}//${host}`)?.host === named.host;
}
