/**
 * Reading the owner's own website for the setup import (D-164). The port names what may be asked
 * and what comes back; the https adapter (https.ts) is the only code that opens a connection, and
 * it checks every address a name resolves to, at every redirect, before connecting to exactly
 * that address. The fake (fake.ts) answers from a table, for tests and the simulator.
 */

export type FetchRefusal =
	/** Not https, a login in the address, another port, or not a public name. */
	| "bad_address"
	/** The name resolves to an address that is not on the public internet. */
	| "blocked_address"
	| "dns_failed"
	/** A redirect to somewhere the caller does not follow (another site, http). */
	| "redirect_refused"
	| "too_many_redirects"
	| "timeout"
	/** Not a web page (another content type), or compressed when asked not to be. */
	| "not_a_page"
	/** The site answered with a status that is not 2xx. */
	| "http_error"
	| "network";

export interface FetchedPage {
	/** The address finally read, after any redirect. */
	readonly url: string;
	readonly status: number;
	readonly content_type: string;
	readonly body: string;
	/** True when the page was longer than the cap and only its start was read. */
	readonly truncated: boolean;
}

export type FetchOutcome =
	| { readonly ok: true; readonly page: FetchedPage }
	| {
			readonly ok: false;
			readonly code: FetchRefusal;
			/** The status, for http_error. */
			readonly status?: number;
	  };

export interface FetchRequest {
	readonly url: URL;
	/** A page must be HTML; robots.txt may be any text. */
	readonly kind: "page" | "robots";
	/** Asked before every hop, the first included: false refuses with redirect_refused. */
	readonly may_follow: (url: URL) => boolean;
	readonly signal: AbortSignal;
}

export interface WebsiteFetcher {
	fetch(request: FetchRequest): Promise<FetchOutcome>;
}
