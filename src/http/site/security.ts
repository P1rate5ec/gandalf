import type { FastifyInstance, FastifyRequest } from "fastify";

/*
 * The website's door. Host must be an address it was built for; a write must come from the site's
 * own pages. Forms also carry a token (visitor.ts): this is the first of two checks.
 */

const CSP =
	"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

export function siteHeaders(https: boolean): Readonly<Record<string, string>> {
	return {
		"content-security-policy": CSP,
		"permissions-policy": "camera=(), microphone=(), geolocation=()",
		"cross-origin-resource-policy": "same-origin",
		"cross-origin-opener-policy": "same-origin",
		"x-content-type-options": "nosniff",
		// Not no-referrer: with it a browser sends "Origin: null" with the site's own forms.
		"referrer-policy": "same-origin",
		"cache-control": "no-store",
		"x-frame-options": "DENY",
		...(https ? { "strict-transport-security": "max-age=31536000" } : {}),
	};
}

export interface Door {
	/** "127.0.0.1:4330", and the public host when one is configured. */
	readonly hosts: ReadonlySet<string>;
	readonly origins: ReadonlySet<string>;
}

const first = (value: string | string[] | undefined): string | undefined =>
	Array.isArray(value) ? value[0] : value;

/** A request that a page of this site made: never another site's, never one that says nothing. */
export function fromOwnPage(request: FastifyRequest, door: Door): boolean {
	const origin = first(request.headers.origin);
	const site = first(request.headers["sec-fetch-site"]);
	if (origin !== undefined && !door.origins.has(origin)) return false;
	if (site !== undefined && site !== "same-origin") return false;
	return origin !== undefined || site !== undefined;
}

export function guardSite(
	app: Pick<FastifyInstance, "addHook">,
	door: Door,
	headers: Readonly<Record<string, string>>,
): void {
	app.addHook("onRequest", async (request, reply) => {
		for (const [name, value] of Object.entries(headers))
			reply.header(name, value);
		if (!door.hosts.has(request.headers.host ?? ""))
			return reply.code(421).type("text/plain").send("Wrong address.");
		// HEAD asks for a GET's headers and changes nothing.
		const reads = request.method === "GET" || request.method === "HEAD";
		if (!reads && !fromOwnPage(request, door))
			return reply
				.code(403)
				.type("text/plain")
				.send("This form can only be sent from this website.");
	});
}
