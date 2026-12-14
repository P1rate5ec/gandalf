import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import type { IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { nextAddress } from "../../domain/onboarding/site_address.js";
import { publicAddress } from "./addresses.js";
import type { FetchOutcome, FetchRequest, WebsiteFetcher } from "./port.js";

/*
 * The website import's only connection to the internet (D-164). For every hop, the first and each
 * redirect: the address must pass the import's rules (https, no login, port 443, a public name)
 * and the caller's `may_follow`; the name is resolved once and every address it gives must be
 * public; the connection then goes to that one checked address (the TLS name and Host header stay
 * the site's), so a second lookup that answers differently (DNS rebinding) is never made. The
 * socket's peer is checked again once connected. Each answer is capped in size and time,
 * compressed answers are refused (we ask for none), and nothing from the owner's computer is sent
 * beyond the request line and a fixed User-Agent. No proxy is used: a proxy would resolve the
 * name itself and the check would not hold.
 */

export interface ResolvedAddress {
	readonly address: string;
	readonly family: 4 | 6;
}

export type Resolver = (host: string) => Promise<readonly ResolvedAddress[]>;

export interface TransportRequest {
	/** The checked address to connect to. */
	readonly address: string;
	readonly family: 4 | 6;
	/** The site's name: TLS name check and Host header. */
	readonly host: string;
	readonly path: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly max_bytes: number;
	readonly signal: AbortSignal;
}

export interface TransportResponse {
	readonly status: number;
	readonly headers: Readonly<Record<string, string | undefined>>;
	readonly body: Uint8Array;
	readonly truncated: boolean;
	/** The peer the socket really reached. */
	readonly remote_address: string | undefined;
}

export type Transport = (
	request: TransportRequest,
) => Promise<TransportResponse>;

export interface HttpsFetcherOptions {
	readonly resolve?: Resolver;
	readonly transport?: Transport;
	/** The most of one answer that is read. Default 1 MiB. */
	readonly max_bytes?: number;
	/** Per hop, name lookup to last byte. Default 10 s. */
	readonly timeout_ms?: number;
	/** Default 3. */
	readonly max_redirects?: number;
}

export const USER_AGENT =
	"GandalfSetup/1.0 (reads the owner's own website once, at his request)";
const DEFAULTS = {
	max_bytes: 1024 * 1024,
	timeout_ms: 10_000,
	max_redirects: 3,
};

export const systemResolver: Resolver = async (host) => {
	const all: LookupAddress[] = await dnsLookup(host, {
		all: true,
		verbatim: true,
	});
	return all.map((a) => ({
		address: a.address,
		family: a.family === 6 ? 6 : 4,
	}));
};

/** A lookup that answers the one checked address whatever name is asked (Node's `lookup` option). */
export function pinnedLookup(address: string, family: 4 | 6) {
	return (
		_host: string,
		options: { all?: boolean } | number | undefined,
		callback: (...args: unknown[]) => void,
	): void => {
		const all =
			typeof options === "object" && options !== null && options.all === true;
		if (all) callback(null, [{ address, family }]);
		else callback(null, address, family);
	};
}

const headerText = (
	headers: IncomingHttpHeaders,
): Record<string, string | undefined> => {
	const out: Record<string, string | undefined> = {};
	for (const [name, value] of Object.entries(headers))
		out[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
	return out;
};

/** The real transport: node:https to the pinned address, read up to the cap. */
export const nodeTransport: Transport = (r) =>
	new Promise<TransportResponse>((resolve, reject) => {
		const req = httpsRequest({
			host: r.host,
			servername: isIP(r.host) === 0 ? r.host : undefined,
			port: 443,
			path: r.path,
			method: "GET",
			headers: { ...r.headers, host: r.host },
			lookup: pinnedLookup(r.address, r.family) as never,
			agent: false,
			signal: r.signal,
		});
		let remote: string | undefined;
		req.on("socket", (socket) => {
			socket.once("connect", () => {
				remote = socket.remoteAddress;
				if (remote !== r.address) req.destroy(new Error("peer_mismatch"));
			});
			socket.once("secureConnect", () => {
				remote = socket.remoteAddress;
				if (remote !== r.address) req.destroy(new Error("peer_mismatch"));
			});
		});
		req.on("error", reject);
		req.on("response", (res) => {
			const chunks: Buffer[] = [];
			let size = 0;
			let truncated = false;
			const finish = () =>
				resolve({
					status: res.statusCode ?? 0,
					headers: headerText(res.headers),
					body: new Uint8Array(Buffer.concat(chunks)),
					truncated,
					remote_address: remote ?? res.socket?.remoteAddress,
				});
			res.on("data", (chunk: Buffer) => {
				if (truncated) return;
				const room = r.max_bytes - size;
				if (chunk.length > room) {
					chunks.push(chunk.subarray(0, room));
					size = r.max_bytes;
					truncated = true;
					finish();
					res.destroy();
					req.destroy();
					return;
				}
				chunks.push(chunk);
				size += chunk.length;
			});
			res.on("end", () => {
				if (!truncated) finish();
			});
			res.on("error", (error) => {
				if (!truncated) reject(error);
			});
		});
		req.end();
	});

const pageType = (type: string): boolean =>
	/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type.trim());

export class HttpsFetcher implements WebsiteFetcher {
	readonly #resolve: Resolver;
	readonly #transport: Transport;
	readonly #o: typeof DEFAULTS;

	constructor(options: HttpsFetcherOptions = {}) {
		this.#resolve = options.resolve ?? systemResolver;
		this.#transport = options.transport ?? nodeTransport;
		this.#o = {
			max_bytes: options.max_bytes ?? DEFAULTS.max_bytes,
			timeout_ms: options.timeout_ms ?? DEFAULTS.timeout_ms,
			max_redirects: options.max_redirects ?? DEFAULTS.max_redirects,
		};
	}

	async fetch(request: FetchRequest): Promise<FetchOutcome> {
		let url = request.url;
		for (let hop = 0; hop <= this.#o.max_redirects; hop++) {
			const checked = nextAddress(url.href, url);
			if (!checked.ok)
				return {
					ok: false,
					code: hop === 0 ? "bad_address" : "redirect_refused",
				};
			url = checked.url;
			if (!request.may_follow(url))
				return { ok: false, code: "redirect_refused" };
			const answer = await this.#hop(url, request);
			if ("outcome" in answer) return answer.outcome;
			url = answer.next;
		}
		return { ok: false, code: "too_many_redirects" };
	}

	async #hop(
		url: URL,
		request: FetchRequest,
	): Promise<{ outcome: FetchOutcome } | { next: URL }> {
		const no = (code: FetchOutcome & { ok: false }) => ({ outcome: code });
		const timer = AbortSignal.timeout(this.#o.timeout_ms);
		const signal = AbortSignal.any([request.signal, timer]);
		if (signal.aborted) return no({ ok: false, code: "timeout" });
		let addresses: readonly ResolvedAddress[];
		try {
			addresses = await Promise.race([
				this.#resolve(url.hostname),
				new Promise<never>((_, reject) =>
					signal.addEventListener("abort", () => reject(new Error("timeout")), {
						once: true,
					}),
				),
			]);
		} catch {
			return no({ ok: false, code: signal.aborted ? "timeout" : "dns_failed" });
		}
		if (addresses.length === 0) return no({ ok: false, code: "dns_failed" });
		// Every address must be public: a name that also points inside is refused whole.
		if (!addresses.every((a) => publicAddress(a.address)))
			return no({ ok: false, code: "blocked_address" });
		const pinned = addresses[0] as ResolvedAddress;
		let response: TransportResponse;
		try {
			response = await this.#transport({
				address: pinned.address,
				family: pinned.family,
				host: url.hostname,
				path: `${url.pathname}${url.search}`,
				headers: {
					"user-agent": USER_AGENT,
					accept:
						request.kind === "page"
							? "text/html,application/xhtml+xml;q=0.9"
							: "text/plain",
					"accept-encoding": "identity",
				},
				max_bytes: this.#o.max_bytes,
				signal,
			});
		} catch {
			return no({ ok: false, code: signal.aborted ? "timeout" : "network" });
		}
		if (
			response.remote_address !== undefined &&
			response.remote_address !== pinned.address
		)
			return no({ ok: false, code: "blocked_address" });
		const { status, headers } = response;
		if (status >= 300 && status < 400) {
			const location = headers.location;
			if (location === undefined || location === "")
				return no({ ok: false, code: "http_error", status });
			const next = nextAddress(location, url);
			if (!next.ok) return no({ ok: false, code: "redirect_refused" });
			return { next: next.url };
		}
		if (status < 200 || status >= 300)
			return no({ ok: false, code: "http_error", status });
		const encoding = (headers["content-encoding"] ?? "identity")
			.trim()
			.toLowerCase();
		if (encoding !== "" && encoding !== "identity")
			return no({ ok: false, code: "not_a_page" });
		const type = headers["content-type"] ?? "";
		if (
			request.kind === "page"
				? !pageType(type)
				: !/^text\//i.test(type.trim()) && type !== ""
		)
			return no({ ok: false, code: "not_a_page" });
		return {
			outcome: {
				ok: true,
				page: {
					url: url.href,
					status,
					content_type: type.slice(0, 100),
					body: new TextDecoder("utf-8", { fatal: false }).decode(
						response.body,
					),
					truncated: response.truncated,
				},
			},
		};
	}
}
