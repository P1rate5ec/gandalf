// The website adapter's guards (D-164): every hop's addresses checked, the connection pinned to the
// checked address (DNS rebinding), redirects to private places refused, and the caps. No network:
// the resolver and the transport are stand-ins that record what they were asked.
import { describe, expect, test } from "vitest";
import {
	HttpsFetcher,
	pinnedLookup,
	type ResolvedAddress,
	type TransportRequest,
	type TransportResponse,
} from "../../../src/adapters/website/https.js";
import type { FetchRequest } from "../../../src/adapters/website/port.js";
import { sameSite } from "../../../src/domain/onboarding/site_address.js";

const PUBLIC = "93.184.216.34";
const START = new URL("https://birchline.example.com/");

function setup(
	dns: Record<string, string[] | (() => string[])>,
	answers: (r: TransportRequest) => Partial<TransportResponse> | Promise<never>,
) {
	const lookups: string[] = [];
	const connects: TransportRequest[] = [];
	const fetcher = new HttpsFetcher({
		resolve: async (host) => {
			lookups.push(host);
			const entry = dns[host];
			const list = typeof entry === "function" ? entry() : (entry ?? []);
			return list.map(
				(address): ResolvedAddress => ({
					address,
					family: address.includes(":") ? 6 : 4,
				}),
			);
		},
		transport: async (r) => {
			connects.push(r);
			const a = await answers(r);
			return {
				status: 200,
				headers: { "content-type": "text/html; charset=utf-8" },
				body: new TextEncoder().encode("<p>hi</p>"),
				truncated: false,
				remote_address: r.address,
				...a,
			};
		},
		timeout_ms: 200,
	});
	return { fetcher, lookups, connects };
}

const ask = (url = START, extra: Partial<FetchRequest> = {}): FetchRequest => ({
	url,
	kind: "page",
	may_follow: (u) => sameSite(u, START),
	signal: new AbortController().signal,
	...extra,
});

describe("addresses, at every hop", () => {
	test("a public name is read, connected to the checked address with the site's name", async () => {
		const s = setup({ "birchline.example.com": [PUBLIC] }, () => ({}));
		const got = await s.fetcher.fetch(ask());
		expect(got.ok).toBe(true);
		expect(s.connects[0]).toMatchObject({
			address: PUBLIC,
			host: "birchline.example.com",
			path: "/",
		});
		expect(s.connects[0]?.headers["accept-encoding"]).toBe("identity");
	});

	test.each([
		["127.0.0.1"],
		["10.0.0.5"],
		["169.254.169.254"],
		["::1"],
		["::ffff:192.168.0.1"],
	])(
		"a name that resolves to %s is refused before any connection",
		async (address) => {
			const s = setup({ "birchline.example.com": [address] }, () => ({}));
			expect(await s.fetcher.fetch(ask())).toEqual({
				ok: false,
				code: "blocked_address",
			});
			expect(s.connects).toHaveLength(0);
		},
	);

	test("a name with one private address among public ones is refused whole", async () => {
		const s = setup(
			{ "birchline.example.com": [PUBLIC, "10.0.0.1"] },
			() => ({}),
		);
		expect(await s.fetcher.fetch(ask())).toEqual({
			ok: false,
			code: "blocked_address",
		});
		expect(s.connects).toHaveLength(0);
	});

	test.each([
		["https://127.0.0.1/", "redirect_refused"],
		["https://10.0.0.1/admin", "redirect_refused"],
		["https://169.254.169.254/latest/meta-data/", "redirect_refused"],
		["http://birchline.example.com/", "redirect_refused"],
		["https://birchline.example.com:8443/", "redirect_refused"],
		["https://elsewhere.example.org/", "redirect_refused"],
	])("a redirect to %s is refused", async (location, code) => {
		const s = setup({ "birchline.example.com": [PUBLIC] }, () => ({
			status: 302,
			headers: { location },
		}));
		expect(await s.fetcher.fetch(ask())).toEqual({ ok: false, code });
		expect(s.connects).toHaveLength(1);
	});

	test("a redirect to a public name that resolves inside is refused at that hop", async () => {
		const s = setup(
			{
				"birchline.example.com": [PUBLIC],
				"www.birchline.example.com": ["10.1.1.1"],
			},
			(r) =>
				r.host === "birchline.example.com"
					? {
							status: 301,
							headers: { location: "https://www.birchline.example.com/" },
						}
					: {},
		);
		expect(await s.fetcher.fetch(ask())).toEqual({
			ok: false,
			code: "blocked_address",
		});
		expect(s.connects.map((c) => c.address)).toEqual([PUBLIC]);
		expect(s.lookups).toEqual([
			"birchline.example.com",
			"www.birchline.example.com",
		]);
	});

	test("DNS rebinding: one lookup per hop, and the connection goes to the address that was checked", async () => {
		let n = 0;
		const s = setup(
			{ "birchline.example.com": () => (n++ === 0 ? [PUBLIC] : ["127.0.0.1"]) },
			(r) =>
				r.path === "/" ? { status: 302, headers: { location: "/next" } } : {},
		);
		// Hop 1 is checked and pinned to the public address; hop 2 resolves again, now inside: refused.
		expect(await s.fetcher.fetch(ask())).toEqual({
			ok: false,
			code: "blocked_address",
		});
		expect(s.connects.map((c) => c.address)).toEqual([PUBLIC]);
		expect(s.lookups).toHaveLength(2);
	});

	test("a socket that reached another peer than the pinned one is refused", async () => {
		const s = setup({ "birchline.example.com": [PUBLIC] }, () => ({
			remote_address: "127.0.0.1",
		}));
		expect(await s.fetcher.fetch(ask())).toEqual({
			ok: false,
			code: "blocked_address",
		});
	});

	test("the pinned lookup answers the checked address whatever name is asked", () => {
		const lookup = pinnedLookup(PUBLIC, 4);
		const seen: unknown[][] = [];
		lookup("anything.example", {}, (...args) => seen.push(args));
		lookup("anything.example", { all: true }, (...args) => seen.push(args));
		expect(seen).toEqual([
			[null, PUBLIC, 4],
			[null, [{ address: PUBLIC, family: 4 }]],
		]);
	});
});

describe("caps and refusals", () => {
	test("too many redirects", async () => {
		let i = 0;
		const s = setup({ "birchline.example.com": [PUBLIC] }, () => ({
			status: 302,
			headers: { location: `/r${i++}` },
		}));
		expect(await s.fetcher.fetch(ask())).toEqual({
			ok: false,
			code: "too_many_redirects",
		});
		expect(s.connects).toHaveLength(4);
	});
	test("a compressed answer or one that is not a page is refused", async () => {
		const gz = setup({ "birchline.example.com": [PUBLIC] }, () => ({
			headers: { "content-type": "text/html", "content-encoding": "gzip" },
		}));
		expect(await gz.fetcher.fetch(ask())).toMatchObject({
			ok: false,
			code: "not_a_page",
		});
		const img = setup({ "birchline.example.com": [PUBLIC] }, () => ({
			headers: { "content-type": "image/png" },
		}));
		expect(await img.fetcher.fetch(ask())).toMatchObject({
			ok: false,
			code: "not_a_page",
		});
	});
	test("a status that is not 2xx", async () => {
		const s = setup({ "birchline.example.com": [PUBLIC] }, () => ({
			status: 503,
		}));
		expect(await s.fetcher.fetch(ask())).toEqual({
			ok: false,
			code: "http_error",
			status: 503,
		});
	});
	test("an answer that never comes is stopped by the hop's time cap", async () => {
		const s = setup(
			{ "birchline.example.com": [PUBLIC] },
			(r) =>
				new Promise<never>((_, reject) =>
					r.signal.addEventListener("abort", () =>
						reject(new Error("aborted")),
					),
				),
		);
		expect(await s.fetcher.fetch(ask())).toEqual({
			ok: false,
			code: "timeout",
		});
	});
	test("a page over the size cap is kept only to the cap and said so", async () => {
		const s = setup({ "birchline.example.com": [PUBLIC] }, (r) => {
			expect(r.max_bytes).toBe(1024 * 1024);
			return { truncated: true };
		});
		const got = await s.fetcher.fetch(ask());
		expect(got.ok && got.page.truncated).toBe(true);
	});
	test("no name resolves", async () => {
		const s = setup({}, () => ({}));
		expect(await s.fetcher.fetch(ask())).toEqual({
			ok: false,
			code: "dns_failed",
		});
	});
	test("a first address that breaks the rules", async () => {
		const s = setup({}, () => ({}));
		expect(await s.fetcher.fetch(ask(new URL("https://127.0.0.1/")))).toEqual({
			ok: false,
			code: "bad_address",
		});
		expect(s.lookups).toHaveLength(0);
	});
});
